"""Critérios editoriais para classificar uma informação do acervo.

Cada categoria tem sua própria escala. Uma leitura validada pode documentar
um dado pouco específico. Uma fonte oficial pode sustentar uma afirmação
direta, uma aproximação ou apenas uma hipótese. Os níveis não são somados.
"""
from collections.abc import Mapping

from pydantic import ValidationError

from .historical_dates import HistoricalDate


def _levels(*rows: tuple[str, str, str]) -> list[dict]:
    return [
        {"level": number, "title": title, "description": description, "example": example}
        for number, (title, description, example) in enumerate(rows, start=1)
    ]


RUBRICS = {
    "date": {
        "label": "Data",
        "purpose": "Classifica a precisão da data registrada, incluindo os limites inferidos e o horário quando houver.",
        "levels": _levels(
            ("Período amplo",
             "Há um período reconhecível, como século, década ou época aproximada, sem um ano de referência sustentado.",
             "Década de 1850."),
            ("Limite anterior ou posterior",
             "A evidência situa o fato estritamente antes ou depois de um ano ou de uma data de referência.",
             "Óbito antes de 30 de maio de 1889."),
            ("Data aproximada ou calculada",
             "A evidência permite uma estimativa ou um intervalo entre datas. Registre a relação de onde veio o cálculo, quando houver.",
             "Nascimento entre 31 de maio de 1858 e 30 de maio de 1859, calculado pela idade declarada no casamento."),
            ("Ano conhecido",
             "O ano do fato está identificado. Mês e dia permanecem desconhecidos.",
             "1913."),
            ("Ano e mês conhecidos",
             "O mês e o ano estão identificados. O evento pode ter ocorrido em qualquer dia daquele mês.",
             "Janeiro de 1913."),
            ("Dia completo",
             "Ano, mês e dia estão identificados. O horário permanece desconhecido.",
             "30 de janeiro de 1913."),
            ("Dia e parte do dia",
             "A fonte informa a data completa e uma parte do dia, sem hora numérica.",
             "30 de janeiro de 1913, pela manhã."),
            ("Dia e hora",
             "A fonte permite indicar a hora no dia conhecido. A precisão chega à hora, e os minutos continuam desconhecidos.",
             "30 de janeiro de 1913, pelas oito horas (~08:00)."),
            ("Dia, hora e minutos",
             "A data completa e o horário chegam aos minutos ou segundos. Se o horário for aproximado, a aproximação permanece explícita.",
             "30 de janeiro de 1913, às 08h45."),
            ("Horário de início e fim corroborados",
             "Data, horário de início e horário de fim ou duração estão documentados com precisão de minutos. Fontes independentes corroboram os horários e identificam o mesmo evento.",
             "30 de janeiro de 1913, das 08h45 às 10h00, com início e fim confirmados em documentos distintos."),
        ),
    },
    "name": {
        "label": "Nome",
        "purpose": "Classifica quanto a forma do nome ajuda a identificar a pessoa e quais documentos sustentam essa leitura.",
        "levels": _levels(
            ("Abreviação ou primeiro nome",
             "O trecho traz uma abreviação ou um único nome dado. O dado orienta a leitura, mas é vago para identificar uma pessoa específica.",
             "MNL ou Manuel."),
            ("Nome composto",
             "O trecho informa mais de um nome dado. A combinação ajuda a distinguir pessoas que têm o mesmo primeiro nome.",
             "Manuel Antônio, em contraste com Manuel Francisco."),
            ("Nome com sobrenome",
             "A fonte documenta o nome dado e pelo menos um sobrenome. A forma completa já serve como referência histórica.",
             "Manuel Antônio Fernandes."),
            ("Nome completo consistente",
             "Documentos distintos registram a mesma forma completa e a evidência permite atribuí-los à mesma pessoa.",
             "Manuel Fernandes em dois assentos com a mesma filiação."),
            ("Assinatura do próprio indivíduo",
             "A própria pessoa assinou seu nome completo em um documento identificável. A assinatura sustenta a grafia e a participação que o documento registra.",
             "Manuel Antônio Fernandes, conforme a assinatura dele no documento."),
        ),
    },
    "location": {
        "label": "Localização",
        "purpose": "Classifica a menor unidade territorial ou espaço físico sustentado pela fonte e adequado à época do fato.",
        "levels": _levels(
            ("Área geográfica ampla",
             "A fonte permite situar a informação em um continente, zona marítima ou outra unidade geográfica ampla.",
             "América do Sul."),
            ("País",
             "O país está identificado. Use a designação adequada à época ou registre a correspondência histórica separadamente.",
             "Portugal."),
            ("Macrorregião",
             "A localização está delimitada a uma região ampla dentro do país, eventualmente abrangendo várias unidades administrativas.",
             "Região Sudeste do Brasil."),
            ("Unidade regional administrativa",
             "Uma unidade administrativa acima do município está identificada, como estado, província ou distrito português.",
             "Minas Gerais."),
            ("Município ou cidade",
             "O município, concelho ou cidade do fato está identificado.",
             "Concelho de Valpaços."),
            ("Freguesia ou divisão local",
             "Uma freguesia, distrito municipal ou divisão equivalente está identificada dentro da unidade maior. Use os limites da época do fato.",
             "Freguesia histórica de Fiães, em Valpaços."),
            ("Lugar, vila ou bairro",
             "A fonte localiza o evento em uma povoação, aldeia, bairro ou lugar identificável dentro da divisão local.",
             "Lugar da Igreja, na freguesia registrada."),
            ("Via ou referência local",
             "A fonte identifica uma rua, caminho, praça ou ponto de referência dentro da povoação.",
             "Rua da Fonte."),
            ("Edifício ou número de porta",
             "Um edifício, igreja, propriedade ou número de porta distingue o local. O vínculo entre o fato e o edifício deve constar da evidência.",
             "Batismo na igreja paroquial identificada pelo assento."),
            ("Local exato corroborado",
             "Fontes independentes permitem localizar com precisão o terreno, edifício ou divisão interna que interessa ao fato, com coordenadas ou outra referência verificável.",
             "Quarto 201 de um edifício identificado por planta, número de porta e coordenadas."),
        ),
    },
    "event": {
        "label": "Evento",
        "purpose": "Classifica quão bem se pode reconstruir um fato, do tipo de evento até data, lugar e participantes documentados.",
        "levels": _levels(
            ("Tipo de evento identificado",
             "O fato é afirmado pela evidência e seu tipo está claro. Uma hipótese sem ocorrência confirmável pode ser registrada separadamente.",
             "O registro informa que houve casamento."),
            ("Tipo e ano aproximado",
             "O tipo de evento está identificado e há uma estimativa de ano sustentada pela evidência.",
             "Casamento por volta de 1930."),
            ("Tipo e ano conhecido",
             "O tipo de evento e o ano estão identificados.",
             "Casamento em 1932."),
            ("Tipo, ano e lugar aproximado",
             "Além do tipo e do ano, há uma referência territorial que situa o evento.",
             "Casamento em 1932, em Portugal."),
            ("Tipo, data e local",
             "O dia completo e o município, cidade ou freguesia estão documentados para o evento.",
             "Casamento em 2 de fevereiro de 1932 em Braga."),
            ("Evento ligado a documento",
             "Uma transcrição ou documento identificável sustenta o fato, sua data, localização e os participantes principais.",
             "Transcrição identificada de um assento com nome dos nubentes, dia e freguesia."),
            ("Evento em imagem oficial",
             "A imagem de um documento oficial identificável permite inspecionar o registro do próprio evento.",
             "Assento de casamento consultado na imagem do livro."),
            ("Evento com participantes e detalhes",
             "Além dos dados principais e da imagem, detalhes relevantes estão ligados ao evento, como testemunhas, filiação, idades ou celebrante.",
             "Casamento com nubentes, pais e testemunhas identificados."),
            ("Evento corroborado",
             "Fontes independentes convergem sobre o mesmo fato e seus participantes principais. Quando houver diferenças, elas ficam visíveis.",
             "Registro civil e assento religioso sustentam a mesma celebração, com identificação conferida."),
            ("Evento reconstituído e revisado",
             "Fontes independentes e localizáveis sustentam a reconstrução, com participantes, papéis, data e local precisos. Registre início e fim quando relevantes e explique divergências materiais.",
             "Evento com papéis e sequência documentados, referências completas e revisão das divergências entre as fontes."),
        ),
    },
    "source": {
        "label": "Fonte e imagem",
        "purpose": "Classifica a referência que sustenta a informação, considerando origem, imagem, possibilidade de localizar o documento e corroborar a afirmação.",
        "levels": _levels(
            ("Tradição oral atribuída",
             "Há uma pessoa ou tradição identificável que transmite a informação. Registre quem contou e de onde veio a lembrança, quando conhecido.",
             "Uma avó identificada recordava um nascimento em 1913."),
            ("Anotação pessoal ou informal",
             "Um material pessoal ou informal suporta a referência, com contexto suficiente para identificar sua origem.",
             "Nome escrito em um álbum familiar preservado."),
            ("Imagem ou citação contextualizada",
             "Há uma fotografia com legenda, citação identificável ou referência similar, com origem incompleta.",
             "Fotografia legendada com nome, sem indicação de data ou autor."),
            ("Documento textual sem imagem",
             "Uma transcrição ou texto permite identificar a fonte de origem. A imagem do documento original ainda não está acessível.",
             "Transcrição de certidão que identifica o cartório e o registro."),
            ("Documento oficial com imagem",
             "Uma imagem permite conferir o documento oficial. A natureza civil, paroquial ou outra deve ser registrada conforme a época e o conteúdo.",
             "Imagem de um assento em livro paroquial."),
            ("Documento plenamente localizado",
             "A imagem está vinculada a uma referência que permite reencontrar o trecho, como arquivo, fundo, livro, folha e número do registro, quando existentes.",
             "Arquivo distrital, fundo paroquial, livro B-1, folha 23, assento 45."),
            ("Corroboração de contexto",
             "Uma segunda fonte sustenta parte relevante do contexto da afirmação, como identidade, época ou localização.",
             "A certidão identifica a pessoa e um censo da época confirma sua morada."),
            ("Corroboração independente da afirmação",
             "Duas ou mais fontes produzidas independentemente sustentam a mesma afirmação. Cópias e transcrições de um original contam como a mesma fonte.",
             "Batismo e casamento confirmam de forma independente os nomes dos pais."),
            ("Conjunto revisado por terceira parte",
             "As fontes independentes e suas imagens foram comparadas e a conclusão recebeu revisão identificada de uma terceira parte com competência para avaliar a evidência.",
             "Certidão e censo citados junto à revisão assinada do cruzamento."),
            ("Proveniência e conclusão reconstituíveis",
             "Referências e imagens completas permitem reproduzir a conclusão. A revisão documenta a independência das fontes, os trechos usados e o tratamento de contradições.",
             "Dossiê com imagens, páginas, proveniência, fontes independentes e revisão que resolve divergências registradas."),
        ),
    },
    "attribute": {
        "label": "Atributo",
        "purpose": "Classifica dados sobre a vida e o contexto de uma pessoa, como ocupação, morada, assinatura, obras produzidas ou objetos usados.",
        "levels": _levels(
            ("Suposição registrada",
             "Há uma hipótese explícita sobre o atributo. Mantenha a hipótese como tal, com a indicação que a originou.",
             "Possível atividade comercial sugerida por objetos em uma fotografia."),
            ("Inferência fundamentada",
             "Um indício concreto torna o atributo provável. A ligação entre o indício e a conclusão permanece visível.",
             "Aparece repetidamente como comprador de sementes e provavelmente trabalhava na agricultura."),
            ("Menção explícita",
             "A fonte menciona diretamente o atributo da pessoa, mesmo que sem indicação de época ou contexto.",
             "Era comerciante."),
            ("Menção com detalhes",
             "A menção informa uma especialidade, função, vínculo ou outra informação que distingue o atributo.",
             "Comerciante de tecidos."),
            ("Atributo documentado",
             "Um documento identificável liga o atributo à pessoa. Guarde o trecho ou a imagem que sustenta o dado.",
             "A assinatura da pessoa é visível na folha de um contrato identificado."),
            ("Atributo em fontes distintas",
             "Mais de uma fonte liga o mesmo atributo à mesma pessoa e permite delimitar pelo menos parte do seu contexto.",
             "Dois documentos vinculam a mesma pessoa ao comércio de tecidos."),
            ("Registro oficial do atributo",
             "Um documento oficial registra diretamente o atributo da pessoa para o período em questão.",
             "A profissão de lavrador está mencionada no assento de casamento."),
            ("Atributo com lugar, data ou vínculo preciso",
             "O atributo é documentado com detalhes verificáveis, como data, endereço, estabelecimento, título da obra ou contexto de uso.",
             "Obra assinada, com título, data e local de exposição documentados."),
            ("Atributo contextualizado",
             "A evidência descreve como o atributo se relacionava com a vida da pessoa, com outros dados de contexto e uma janela temporal sustentada.",
             "Endereço da loja, período de atividade e papel comercial documentados em fontes do contexto local."),
            ("Atributo corroborado e revisado",
             "Fontes independentes e localizáveis sustentam o atributo e seus detalhes. A revisão registra autoria, identidade, contexto e divergências relevantes.",
             "Obra atribuída por assinatura, catálogo contemporâneo e documentação de proveniência revisada."),
        ),
    },
}


def date_level(detail: Mapping[str, object] | HistoricalDate | None, corroborated: bool = False) -> int | None:
    """Sugere a especificidade estrutural de uma data já normalizada.

    A corroboração só pode vir de uma avaliação explícita das fontes.
    Uma referência usada como âncora de cálculo não torna a data exata.
    """
    if not detail:
        return None
    try:
        historical_date = HistoricalDate.model_validate(detail)
    except ValidationError:
        return None

    if historical_date.qualifier == "broad":
        return 1
    if historical_date.qualifier in ("before", "after"):
        return 2
    if historical_date.qualifier in ("about", "calculated", "between"):
        return 3
    if historical_date.precision == "year":
        return 4
    if historical_date.precision == "month":
        return 5
    if historical_date.time is None:
        return 7 if historical_date.day_part else 6
    if historical_date.time_precision == "hour":
        return 8
    if corroborated and historical_date.time_end is not None and not historical_date.time_approximate:
        return 10
    return 9
