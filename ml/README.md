# Model training experiments (research, not wired into the app)

Scripts to train and compare anemia classifiers on conjunctiva images.

```
python -m venv venv && venv/Scripts/pip install -r ml/requirements.txt
python ml/train_classical.py <image_dir> --out ml/out
python ml/train_cnn.py <image_dir> --out ml/out
```

## Data used
"Application of Machine Learning in Detecting Iron Deficiency Anemia Using Conjunctiva image Dataset from Ghana"
(Appiahene, Asare, Donkoh; Mendeley Data, DOI 10.17632/nt7r8hv2pz.1, CC BY 4.0).
Segmented conjunctiva crops (RGBA) of children under 6, labelled anemic / non-anemic only (no Hb values).
The data is **not** in this repo; download it yourself and pass the folder.

After removing byte-identical augmentations: 506 images from 455 original photos (283 anemic, 223 not).

## Protocol
Repeated 5-fold StratifiedGroupKFold grouped by original photo id (augmented variants never straddle train/test).
Features are colour statistics (L*a*b*, saturation, chromatic ratios) of masked pixels; no size or shape features.

## Results (out-of-fold, `results/report.json`)
| Model | AUC | Acc | Sens | Spec |
|---|---|---|---|---|
| Logistic regression | 0.69 | 0.64 | 0.64 | 0.64 |
| SVM (RBF) | 0.75 | 0.68 | 0.76 | 0.59 |
| Random forest | 0.82 | 0.75 | 0.77 | 0.73 |
| **ExtraTrees** | **0.84** | **0.77** | **0.80** | **0.74** |
| Gradient boosting | 0.77 | 0.71 | 0.77 | 0.63 |
| MobileNetV3-small (fine-tuned, 12 epochs) | 0.56 | 0.54 | 0.40 | 0.73 |
| App rule: Pallor Index >= 34 | 0.51 | 0.45 | 0.03 | 0.98 |

## Limits (read before quoting any number)
- Children under 6, pre-segmented crops: **not** the app's input (raw adult phone photos). Expect a domain shift.
- Binary labels only; this cannot train or validate the haemoglobin (g/dL) estimate.
- Small data; the CNN overfit and was not tuned. Scores are cross-validated on one dataset, not independently validated.
- Nothing here is clinically validated and nothing is deployed in the PWA.
