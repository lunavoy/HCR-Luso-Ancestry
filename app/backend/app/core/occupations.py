import unicodedata


_ALIASES = {
    **dict.fromkeys(("jornaleiro", "jornaleira", "jornaleiros", "jornaleiras"), "jornaleiro(a)"),
    **dict.fromkeys(("doméstico", "domestica", "empregada em serviços domésticos", "prendas domésticas",
                     "serviço doméstico", "servico domestico", "dona de casa"), "doméstica"),
}
DEFAULT_DESCRIPTIONS = {
    "jornaleiro(a)": "Trabalhador rural remunerado por jornada de trabalho.",
    "doméstica": "Mulher que presta serviços domésticos contínuos, sem finalidade lucrativa, para uma família no âmbito da residência.",
}


def occupation_key(value: str) -> str:
    key = unicodedata.normalize("NFC", " ".join(value.casefold().split()))
    return _ALIASES.get(key, key)
