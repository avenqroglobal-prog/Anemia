"""Fine-tune a small pretrained CNN (MobileNetV3-small) on conjunctiva crops.

Usage: python ml/train_cnn.py <image_dir> [--epochs 12] [--out ml/out]
Same grouped 5-fold protocol and de-duplicated image list as train_classical.py.
Pretrained ImageNet weights are fetched by torchvision on first use.
"""
import argparse, json, os, sys
import numpy as np
import torch, torch.nn as nn
from PIL import Image
from sklearn.model_selection import StratifiedGroupKFold
from torchvision import models, transforms as T

sys.path.insert(0, os.path.dirname(__file__))
from train_classical import dedupe, load, metrics

SIZE = 128
MEAN, STD = [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]


def composite(path):
    """RGBA crop -> square RGB on neutral gray, aspect preserved."""
    im = Image.open(path).convert("RGBA")
    bg = Image.new("RGBA", im.size, (124, 116, 104, 255))
    bg.alpha_composite(im)
    rgb = bg.convert("RGB")
    s = max(rgb.size)
    sq = Image.new("RGB", (s, s), (124, 116, 104))
    sq.paste(rgb, ((s - rgb.width) // 2, (s - rgb.height) // 2))
    return sq.resize((SIZE, SIZE), Image.BILINEAR)


class Data(torch.utils.data.Dataset):
    def __init__(self, imgs, ys, train):
        self.imgs, self.ys = imgs, ys
        aug = [T.RandomHorizontalFlip(), T.RandomVerticalFlip(), T.RandomRotation(20, fill=(124, 116, 104)),
               T.ColorJitter(brightness=0.1, contrast=0.1)] if train else []
        self.tf = T.Compose(aug + [T.ToTensor(), T.Normalize(MEAN, STD)])

    def __len__(self): return len(self.ys)
    def __getitem__(self, i): return self.tf(self.imgs[i]), torch.tensor(float(self.ys[i]))


def make_model():
    m = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT)
    m.classifier[-1] = nn.Linear(m.classifier[-1].in_features, 1)
    return m


def fit_predict(tr_imgs, tr_y, te_imgs, epochs, seed):
    torch.manual_seed(seed)
    m = make_model()
    opt = torch.optim.AdamW(m.parameters(), lr=3e-4, weight_decay=1e-2)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs)
    pos = max(tr_y.sum(), 1)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=torch.tensor((len(tr_y) - pos) / pos))
    dl = torch.utils.data.DataLoader(Data(tr_imgs, tr_y, True), batch_size=32, shuffle=True)
    for _ in range(epochs):
        m.train()
        for x, y in dl:
            opt.zero_grad(); loss_fn(m(x).squeeze(1), y).backward(); opt.step()
        sched.step()
    m.eval()
    out = []
    with torch.no_grad():
        for x, _ in torch.utils.data.DataLoader(Data(te_imgs, np.zeros(len(te_imgs)), False), batch_size=64):
            out.append(torch.sigmoid(m(x).squeeze(1)).numpy())
    return np.concatenate(out), m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image_dir"); ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "out"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    torch.set_num_threads(max(1, os.cpu_count() or 1))

    rows = dedupe(load(args.image_dir)[0])
    imgs = [composite(os.path.join(args.image_dir, r[0])) for r in rows]
    y = np.array([r[2] for r in rows]); groups = np.array([r[1] for r in rows])
    oof = np.zeros(len(y))
    for k, (tr, te) in enumerate(StratifiedGroupKFold(5, shuffle=True, random_state=0).split(imgs, y, groups)):
        p, _ = fit_predict([imgs[i] for i in tr], y[tr], [imgs[i] for i in te], args.epochs, k)
        oof[te] = p
        print(f"fold {k}: auc-so-far-fold {metrics(y[te], p)['auc']:.3f}", flush=True)
    res = metrics(y, oof)
    print("mobilenet_v3_small  " + "  ".join(f"{k}={v:.3f}" for k, v in res.items()))
    path = os.path.join(args.out, "report.json")
    rep = json.load(open(path)) if os.path.exists(path) else {}
    rep.setdefault("models", {})["mobilenet_v3_small"] = {k: [float(v), 0.0] for k, v in res.items()}
    json.dump(rep, open(path, "w"), indent=1)


if __name__ == "__main__":
    main()
