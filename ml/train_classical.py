"""Train and compare classical models for conjunctiva anemia classification.

Usage: python ml/train_classical.py <image_dir> [--out ml/out]

Evaluation is grouped by original photo/patient id (variants such as "(2)" or "FV" of the
same photo stay in one fold) so augmented copies cannot leak between train and test.
"""
import argparse, json, os, re, sys
import numpy as np
from sklearn.base import clone
from sklearn.ensemble import ExtraTreesClassifier, HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, confusion_matrix, roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

sys.path.insert(0, os.path.dirname(__file__))
from features import extract, masked_pixels

# Several naming schemes exist: Anemic-001, Anemic-Conj-001, Non-Anemic-001, Non-anemic-Con-001.
# "Anemic-Conj-N-001" is ambiguous (N may mean non-anemic) and is excluded.
NAME = re.compile(r"^(Non-Anemic|Anemic)-(?:Conj?-|Con-)?(\d+)", re.I)


def load(dirpath):
    rows, skipped = [], 0
    for fn in sorted(os.listdir(dirpath)):
        m = NAME.match(fn)
        if re.match(r"^Anemic-Conj-N-", fn, re.I):
            m = None
        if not m or not fn.lower().endswith(".png"):
            skipped += 1
            continue
        px = masked_pixels(os.path.join(dirpath, fn))
        if px is None:
            skipped += 1
            continue
        label = 1 if m.group(1).lower() == "anemic" else 0
        rows.append((fn, f"{m.group(1).lower()}-{int(m.group(2))}", label, extract(px)))
    return rows, skipped


def dedupe(rows):
    """Drop exact feature-duplicates (byte-identical augmentations) to avoid over-weighting."""
    seen, out = set(), []
    for r in rows:
        key = (r[1], tuple(round(v, 4) for v in r[3].values()))
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out


def metrics(y, p, thr=0.5):
    pred = (p >= thr).astype(int)
    tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
    return {"auc": roc_auc_score(y, p), "acc": accuracy_score(y, pred),
            "sens": tp / max(tp + fn, 1), "spec": tn / max(tn + fp, 1)}


def cv_scores(model, X, y, groups, seeds=(0, 1, 2)):
    out = []
    for s in seeds:
        oof = np.zeros(len(y))
        for tr, te in StratifiedGroupKFold(5, shuffle=True, random_state=s).split(X, y, groups):
            m = clone(model).fit(X[tr], y[tr])
            oof[te] = m.predict_proba(X[te])[:, 1]
        out.append(metrics(y, oof))
    return {k: (float(np.mean([o[k] for o in out])), float(np.std([o[k] for o in out]))) for k in out[0]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image_dir")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "out"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    rows, skipped = load(args.image_dir)
    rows = dedupe(rows)
    names = list(rows[0][3].keys())
    X = np.array([[r[3][n] for n in names] for r in rows])
    y = np.array([r[2] for r in rows])
    groups = np.array([r[1] for r in rows])
    print(f"images={len(y)} groups={len(set(groups))} anemic={y.sum()} non={len(y)-y.sum()} skipped={skipped}")

    models = {
        "logreg": make_pipeline(StandardScaler(), LogisticRegression(C=0.5, max_iter=2000, class_weight="balanced")),
        "svm_rbf": make_pipeline(StandardScaler(), SVC(C=2, probability=True, class_weight="balanced", random_state=0)),
        "random_forest": RandomForestClassifier(400, min_samples_leaf=3, class_weight="balanced", n_jobs=-1, random_state=0),
        "extra_trees": ExtraTreesClassifier(400, min_samples_leaf=3, class_weight="balanced", n_jobs=-1, random_state=0),
        "hist_gb": HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=200, random_state=0),
    }
    report = {"n_images": int(len(y)), "n_groups": int(len(set(groups))), "models": {}}

    # Baseline: the app's current rule (Pallor Index >= 34 -> flag), no training.
    pi = X[:, names.index("PI_mean")]
    report["baseline_pallor_threshold_34"] = metrics(y, (pi >= 34).astype(float))
    report["baseline_pallor_auc_only"] = float(roc_auc_score(y, pi))
    print("baseline rule PI>=34:", {k: round(v, 3) for k, v in report["baseline_pallor_threshold_34"].items()})

    for name, model in models.items():
        sc = cv_scores(model, X, y, groups)
        report["models"][name] = sc
        print(f"{name:14s} " + "  ".join(f"{k}={v[0]:.3f}±{v[1]:.3f}" for k, v in sc.items()))

    best = max(report["models"], key=lambda k: report["models"][k]["auc"][0])
    report["best_by_cv_auc"] = best
    print("best:", best)

    # Deployable linear model (exportable to JSON for the PWA), fitted on everything.
    lin = models["logreg"].fit(X, y)
    sc_, lr = lin.named_steps["standardscaler"], lin.named_steps["logisticregression"]
    export = {"features": names, "mean": sc_.mean_.tolist(), "scale": sc_.scale_.tolist(),
              "coef": lr.coef_[0].tolist(), "intercept": float(lr.intercept_[0]),
              "validated": False,
              "note": "Trained on segmented conjunctiva crops of children under 6 (Ghana). Not validated for phone photos or adults."}
    json.dump(export, open(os.path.join(args.out, "logreg_model.json"), "w"), indent=1)
    json.dump(report, open(os.path.join(args.out, "report.json"), "w"), indent=1)
    print("wrote", args.out)


if __name__ == "__main__":
    main()
