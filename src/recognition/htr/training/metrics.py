"""Métricas simples do conjunto de teste HTR."""


def compute_test_metrics(predictions: list[str], references: list[str]) -> dict[str, float]:
    import jiwer

    if len(predictions) != len(references) or not references:
        raise ValueError("O conjunto de teste precisa conter pares de predição e referência.")
    return {
        "cer": float(jiwer.cer(references, predictions)),
        "wer": float(jiwer.wer(references, predictions)),
        "exact_match": sum(a == b for a, b in zip(references, predictions)) / len(references),
    }
