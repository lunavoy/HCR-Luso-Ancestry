"""Identidade da freguesia: leitura do Heráldica Cívica e links da Wikipédia."""
from datetime import date

import pytest

from database import heraldica_civica as h
from database import wikipedia as w

PAGE = '''<html><body><p class="sitename">Freguesia Exemplo</p>
<div id="content"><p>Orago - <b>São Exemplo</b> Área - <b>12.5</b> Km<sup>2</sup></p>
<p>Ordenação heráldica do brasão e bandeira</p>
<p>Segundo o parecer da Comissão de Heráldica da Associação dos Arqueólogos Portugueses de 01/02/2003<br>
Estabelecida em reunião de Assembleia de Freguesia, em 03/04/2003<br>
Publicada no Diário da República n.º 10, 2.ª Série, Parte H de 05/06/2003<br>
<strong>Registado na Direcção Geral de Autarquias Locais, com o n.º 001/2003</strong></p>
<p><b>Armas -</b> Escudo de ouro, torre de vermelho.</p>
<img src="images/armas/xx-exemplo.gif">
<p>Bandeira - <b>De vermelho. Cordão e borlas de ouro.</b></p>
<img src="images/bandeiras/pt-xxex.gif"><div><b>Bandeira (2x3) Estandarte (1X1)</b></div>
<img src="images/base/bnr-back.gif"></div></body></html>'''

UNION = '''<html><body><p class="sitename">Exemplo e Outra</p><div id="content">
<p>Sede - Exemplo Área - 30 Km</p><p>Freguesia criada pela Lei n.º 11-A/2013 de 28/01/2013 que agregou as antigas freguesias de • Exemplo • Outra •</p>
<p>Ordenação heráldica do brasão e bandeira Ainda não Publicada no Diário da República</p>
<p>Armas - Os símbolos heráldicos desta autarquia são desconhecidos ou ainda não se encontram legalizados.</p>
<img src="images/bandeiras/pt-unk.gif"><img src="images/base/bnr-back.gif"></div></body></html>'''


def test_parses_official_ordinance_and_image_urls():
    value = h.parse(PAGE, h.BASE_URL + "xx-exemplo.html")
    assert value.source_name == "Freguesia Exemplo" and value.orago == "São Exemplo" and value.area_km2 == 12.5
    assert value.arms_blazon == "Escudo de ouro, torre de vermelho"
    assert value.flag_blazon == "De vermelho. Cordão e borlas de ouro"
    assert value.arms_image_url == "https://www.heraldicacivica.com/images/armas/xx-exemplo.gif"
    assert value.flag_image_url.endswith("images/bandeiras/pt-xxex.gif")
    assert (value.opinion_date, value.assembly_date, value.publication_date) == (date(2003, 2, 1), date(2003, 4, 3), date(2003, 6, 5))
    assert value.publication.startswith("Publicada no Diário da República n.º 10") and value.dgal_registry == "001/2003"
    assert value.has_official_arms


MUNICIPIO = '''<html><body><p class="sitename">Município da Guarda - Distrito da Guarda</p>
<div id="content"><p>Feriado Municipal - 27 de Novembro Área - 709 Km<sup>2</sup></p>
<p><b>Freguesias - Civil parishes</b></p><p>• Guarda • Almeida •</p>
<p><b>Ordenação heráldica do brasão e bandeira</b></p>
<p>Segundo o parecer da Comissão de Heráldica da Associação dos Arqueólogos Portugueses de 19/01/1927<br>
Portaria do Ministério do Interior de 18/07/1945,<br>
publicada no Diário do Governo n.º 170, 2.ª Série de 23/07/1945</p>
<p><strong>Armas -</strong> Esmaltadas de ouro com um castelo de vermelho.</p>
<img src="images/armas/grd.gif">
<p><span>Bandeira -</span> <b>Quarteada de oito peças de vermelho e branco.</b></p>
<img src="images/bandeiras/pt-grd.gif"><div><b>Bandeira (2x3) Estandarte (1X1)</b></div>
<img src="images/base/bnr-back.gif"></div></body></html>'''


def test_municipality_page_is_detected_and_parsed():
    value = h.parse(MUNICIPIO, h.BASE_URL + "grd.html")
    assert value.kind == "concelho" and value.source_name == "Guarda"
    assert value.arms_image_url == "https://www.heraldicacivica.com/images/armas/grd.gif"
    assert value.opinion_date == date(1927, 1, 19) and value.publication_date == date(1945, 7, 23)
    assert "Diário do Governo" in value.publication and value.merged_from == []


def test_union_without_legal_symbols_has_no_arms_but_keeps_history():
    value = h.parse(UNION, h.BASE_URL + "xx-uniao.html")
    assert not value.has_official_arms and value.arms_image_url is None and value.flag_image_url is None
    assert value.seat == "Exemplo" and value.merged_from == ["Exemplo", "Outra"]
    assert value.creation_act == "Lei n.º 11-A/2013 de 28/01/2013"


@pytest.mark.parametrize("url", ["https://www.heraldicacivica.com/vlp-svalha.html#gsc.tab=0",
                                 "http://heraldicacivica.com/VLP-SVALHA.html"])
def test_heraldry_link_is_normalized(url):
    assert h.page_url(url) == "https://www.heraldicacivica.com/vlp-svalha.html"


@pytest.mark.parametrize("url", ["https://evil.test/vlp-svalha.html", "https://www.heraldicacivica.com/images/x.gif"])
def test_heraldry_rejects_other_hosts_and_non_pages(url):
    with pytest.raises(h.HeraldicaError):
        h.page_url(url)


def test_wikipedia_article_links():
    assert w.article("https://pt.wikipedia.org/wiki/Santa_Valha") == ("pt", "Santa_Valha")
    assert w.article("https://pt.m.wikipedia.org/wiki/S%C3%A3o_Pedro") == ("pt", "São_Pedro")
    for bad in ("https://pt.wikipedia.org/wiki/Ficheiro:X.png", "https://example.org/wiki/X", "https://pt.wikipedia.org/w/index.php"):
        with pytest.raises(w.WikipediaError):
            w.article(bad)
