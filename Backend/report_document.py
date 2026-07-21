"""Generación del informe clínico en formato Word desde datos persistidos."""

from io import BytesIO

from docx import Document
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


ACCENT = "2E74B5"
ACCENT_DARK = "1F4D78"
TEXT = "20252B"
MUTED = "667085"
LIGHT_FILL = "F2F4F7"
STATUS_FILLS = {
    "Pendiente": "FFF4D6",
    "Terminado": "E6F4EA",
    "Aprobado": "E6F4EA",
    "Observado": "FDECEC",
}
TABLE_WIDTH_DXA = 9360
TABLE_INDENT_DXA = 120
CELL_MARGINS_DXA = {"top": 80, "bottom": 80, "start": 120, "end": 120}


def _text(value, fallback="No registrado"):
    if value is None:
        return fallback
    rendered = str(value).strip()
    return rendered or fallback


def _date(value, include_time=False):
    if value is None:
        return "No registrada"
    pattern = "%d/%m/%Y %H:%M" if include_time else "%d/%m/%Y"
    try:
        return value.strftime(pattern)
    except (AttributeError, ValueError):
        return _text(value)


def _full_name(usuario, prefix=""):
    if not usuario:
        return "No registrado"
    name = " ".join(
        part
        for part in (
            _text(getattr(usuario, "nombre", ""), ""),
            _text(getattr(usuario, "apellido", ""), ""),
        )
        if part
    )
    return f"{prefix}{name}" if name else "No registrado"


def _set_run_font(run, size=None, color=TEXT, bold=None, italic=None):
    run.font.name = "Calibri"
    fonts = run._element.get_or_add_rPr().get_or_add_rFonts()
    fonts.set(qn("w:ascii"), "Calibri")
    fonts.set(qn("w:hAnsi"), "Calibri")
    if size is not None:
        run.font.size = Pt(size)
    run.font.color.rgb = RGBColor.from_string(color)
    if bold is not None:
        run.bold = bold
    if italic is not None:
        run.italic = italic


def _set_cell_shading(cell, fill):
    properties = cell._tc.get_or_add_tcPr()
    shading = properties.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        properties.append(shading)
    shading.set(qn("w:fill"), fill)
    shading.set(qn("w:val"), "clear")


def _set_cell_margins(cell):
    properties = cell._tc.get_or_add_tcPr()
    margins = properties.first_child_found_in("w:tcMar")
    if margins is None:
        margins = OxmlElement("w:tcMar")
        properties.append(margins)
    for edge, value in CELL_MARGINS_DXA.items():
        node = margins.find(qn(f"w:{edge}"))
        if node is None:
            node = OxmlElement(f"w:{edge}")
            margins.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def _set_table_borders(table, color="D0D5DD", size="6"):
    properties = table._tbl.tblPr
    borders = properties.first_child_found_in("w:tblBorders")
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        properties.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = borders.find(qn(f"w:{edge}"))
        if element is None:
            element = OxmlElement(f"w:{edge}")
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def _set_table_geometry(table, widths_dxa):
    """Aplica geometria Word fija: tblW/tblInd/tblGrid/tcW coincidentes."""
    if sum(widths_dxa) != TABLE_WIDTH_DXA:
        raise ValueError("La geometría de tabla debe sumar 9360 DXA")

    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    table.autofit = False
    properties = table._tbl.tblPr

    table_width = properties.first_child_found_in("w:tblW")
    if table_width is None:
        table_width = OxmlElement("w:tblW")
        properties.append(table_width)
    table_width.set(qn("w:type"), "dxa")
    table_width.set(qn("w:w"), str(TABLE_WIDTH_DXA))

    indent = properties.first_child_found_in("w:tblInd")
    if indent is None:
        indent = OxmlElement("w:tblInd")
        properties.append(indent)
    indent.set(qn("w:type"), "dxa")
    indent.set(qn("w:w"), str(TABLE_INDENT_DXA))

    layout = properties.first_child_found_in("w:tblLayout")
    if layout is None:
        layout = OxmlElement("w:tblLayout")
        properties.append(layout)
    layout.set(qn("w:type"), "fixed")

    grid = table._tbl.tblGrid
    for child in list(grid):
        grid.remove(child)
    for width in widths_dxa:
        grid_col = OxmlElement("w:gridCol")
        grid_col.set(qn("w:w"), str(width))
        grid.append(grid_col)

    for row in table.rows:
        for index, cell in enumerate(row.cells):
            cell.width = Inches(widths_dxa[index] / 1440)
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            cell_width = cell._tc.get_or_add_tcPr().get_or_add_tcW()
            cell_width.set(qn("w:type"), "dxa")
            cell_width.set(qn("w:w"), str(widths_dxa[index]))
            _set_cell_margins(cell)

    _set_table_borders(table)


def _set_paragraph_border_bottom(paragraph, color=ACCENT_DARK, size="14"):
    properties = paragraph._p.get_or_add_pPr()
    borders = properties.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        properties.append(borders)
    bottom = borders.find(qn("w:bottom"))
    if bottom is None:
        bottom = OxmlElement("w:bottom")
        borders.append(bottom)
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), size)
    bottom.set(qn("w:space"), "6")
    bottom.set(qn("w:color"), color)


def _set_paragraph_border_top(paragraph, color="D0D5DD", size="8"):
    properties = paragraph._p.get_or_add_pPr()
    borders = properties.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        properties.append(borders)
    top = borders.find(qn("w:top"))
    if top is None:
        top = OxmlElement("w:top")
        borders.append(top)
    top.set(qn("w:val"), "single")
    top.set(qn("w:sz"), size)
    top.set(qn("w:space"), "6")
    top.set(qn("w:color"), color)


def _add_page_field(paragraph, field_name):
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    instruction = OxmlElement("w:instrText")
    instruction.set(qn("xml:space"), "preserve")
    instruction.text = field_name
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    placeholder = OxmlElement("w:t")
    placeholder.text = "1"
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.extend((begin, instruction, separate, placeholder, end))
    _set_run_font(run, size=9, color=MUTED)


def _configure_styles(document):
    styles = document.styles
    normal = styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.font.color.rgb = RGBColor.from_string(TEXT)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.10

    heading_tokens = {
        "Heading 1": (16, ACCENT, 16, 8),
        "Heading 2": (13, ACCENT, 12, 6),
        "Heading 3": (12, ACCENT_DARK, 8, 4),
    }
    for style_name, (size, color, before, after) in heading_tokens.items():
        style = styles[style_name]
        style.font.name = "Calibri"
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True

    for style_name in ("List Bullet", "List Number"):
        style = styles[style_name]
        style.font.name = "Calibri"
        style.font.size = Pt(11)
        style.paragraph_format.left_indent = Inches(0.5)
        style.paragraph_format.first_line_indent = Inches(-0.25)
        style.paragraph_format.space_after = Pt(8)
        style.paragraph_format.line_spacing = 1.167


def _add_labeled_value(paragraph, label, value):
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(2)
    paragraph.paragraph_format.line_spacing = 1.10
    label_run = paragraph.add_run(f"{label}: ")
    _set_run_font(label_run, size=11, bold=True)
    value_run = paragraph.add_run(_text(value))
    _set_run_font(value_run, size=11)


def _add_metadata_table(document, rows):
    table = document.add_table(rows=len(rows), cols=4)
    for row_index, values in enumerate(rows):
        row = table.rows[row_index]
        for index, value in enumerate(values):
            cell = row.cells[index]
            cell.text = ""
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_before = Pt(0)
            paragraph.paragraph_format.space_after = Pt(0)
            run = paragraph.add_run(_text(value))
            _set_run_font(
                run,
                size=10.5,
                bold=index in (0, 2),
                color=ACCENT_DARK if index in (0, 2) else TEXT,
            )
            if index in (0, 2):
                _set_cell_shading(cell, LIGHT_FILL)
    _set_table_geometry(table, [1500, 3180, 1500, 3180])
    return table


def _add_status_callout(document, informe):
    estado = _text(getattr(informe, "estado_revision", None), "Pendiente")
    paragraph = document.add_paragraph()
    paragraph.paragraph_format.space_before = Pt(6)
    paragraph.paragraph_format.space_after = Pt(6)
    paragraph.paragraph_format.left_indent = Inches(0.12)
    paragraph.paragraph_format.right_indent = Inches(0.12)
    properties = paragraph._p.get_or_add_pPr()
    shading = OxmlElement("w:shd")
    shading.set(qn("w:fill"), STATUS_FILLS.get(estado, LIGHT_FILL))
    properties.append(shading)
    label = paragraph.add_run("ESTADO DE VALIDACIÓN MÉDICA  ")
    _set_run_font(label, size=10, bold=True, color=ACCENT_DARK)
    value = paragraph.add_run(estado.upper())
    _set_run_font(value, size=10, bold=True, color=TEXT)
    if estado == "Pendiente":
        detail = " - Informe remitido al médico solicitante para decisión final."
    elif estado in {"Terminado", "Aprobado"}:
        detail = f" - Validado el {_date(getattr(informe, 'fecha_revision', None), True)}."
    else:
        detail = " - Devuelto a la especialista para corrección."
    detail_run = paragraph.add_run(detail)
    _set_run_font(detail_run, size=10, color=TEXT)


def _hallazgo_text(hallazgo, index):
    if not isinstance(hallazgo, dict):
        return f"Hallazgo {index}: {_text(hallazgo)}"
    note = _text(hallazgo.get("nota"), "")
    description = _text(hallazgo.get("texto"), "")
    parts = []
    if description:
        parts.append(description)
    if note and note.casefold() not in description.casefold():
        parts.append(f"Nota clínica: {note}")
    if not parts:
        kind = _text(hallazgo.get("tipo"), "anotación").replace("_", " ")
        parts.append(kind.capitalize())
    image_id = hallazgo.get("radiografia_id")
    if image_id:
        parts.append(f"Imagen DICOM #{image_id}")
    return " - ".join(parts)


def build_informe_docx(informe):
    """Devuelve un ``BytesIO`` con un informe Word profesional."""
    estudio = informe.estudio
    orden = estudio.orden
    paciente = orden.paciente
    especialista = informe.especialista
    especialista_usuario = especialista.usuario if especialista else None
    medico = orden.medico
    medico_usuario = medico.usuario if medico else None
    revisor = getattr(informe, "medico_revisor", None)
    revisor_usuario = revisor.usuario if revisor else None

    document = Document()
    _configure_styles(document)
    section = document.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(1)
    section.right_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.header_distance = Inches(0.492)
    section.footer_distance = Inches(0.492)

    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.LEFT
    header.paragraph_format.space_after = Pt(0)
    header_run = header.add_run("VARNETTA  |  SERVICIO DE DIAGNÓSTICO POR IMÁGENES")
    _set_run_font(header_run, size=9, color=MUTED, bold=True)

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    footer_run = footer.add_run("Documento clínico - Página ")
    _set_run_font(footer_run, size=9, color=MUTED)
    _add_page_field(footer, "PAGE")
    footer_run = footer.add_run(" de ")
    _set_run_font(footer_run, size=9, color=MUTED)
    _add_page_field(footer, "NUMPAGES")

    title = document.add_paragraph()
    # Compactacion clinica del masthead: mantiene la escala del preset y deja
    # espacio para la validacion y la firma en informes de una sola pagina.
    title.paragraph_format.space_before = Pt(8)
    title.paragraph_format.space_after = Pt(4)
    title_run = title.add_run("INFORME DE DIAGNÓSTICO POR IMÁGENES")
    _set_run_font(title_run, size=23, color="000000", bold=True)

    subtitle = document.add_paragraph()
    subtitle.paragraph_format.space_before = Pt(0)
    subtitle.paragraph_format.space_after = Pt(8)
    subtitle_run = subtitle.add_run(_text(orden.tipo_estudio, "Estudio de imagen"))
    _set_run_font(subtitle_run, size=14, color="373737")

    _add_labeled_value(
        document.add_paragraph(),
        "Informe",
        f"#{informe.informe_id} - Versión {getattr(informe, 'version', 1) or 1}",
    )
    _add_labeled_value(
        document.add_paragraph(),
        "Especialista",
        _full_name(especialista_usuario),
    )
    _add_labeled_value(
        document.add_paragraph(),
        "Médico solicitante",
        _full_name(medico_usuario),
    )
    rule = document.add_paragraph()
    rule.paragraph_format.space_before = Pt(4)
    rule.paragraph_format.space_after = Pt(6)
    _set_paragraph_border_bottom(rule)

    _add_metadata_table(
        document,
        [
            ("Paciente", f"{paciente.nombre} {paciente.apellido}", "Historia clínica", paciente.historia),
            ("Documento", paciente.ci, "Sexo", paciente.sexo),
            ("Fecha de estudio", _date(estudio.fecha_estudio), "Orden", f"#{orden.orden_id}"),
            ("Proyección", getattr(estudio, "proyeccion", None), "Servicio", getattr(estudio, "servicio", None)),
        ],
    )

    _add_status_callout(document, informe)

    document.add_heading("Hallazgos y mediciones DICOM", level=1)
    hallazgos = getattr(informe, "hallazgos", None) or []
    if hallazgos:
        for index, hallazgo in enumerate(hallazgos, start=1):
            paragraph = document.add_paragraph(style="List Bullet")
            run = paragraph.add_run(_hallazgo_text(hallazgo, index))
            _set_run_font(run, size=11)
    else:
        paragraph = document.add_paragraph(
            "No se registraron mediciones o anotaciones estructuradas."
        )
        paragraph.paragraph_format.space_after = Pt(8)

    document.add_heading("Conclusión diagnóstica", level=1)
    conclusion = document.add_paragraph(
        _text(informe.conclusion, "Sin conclusión registrada.")
    )
    conclusion.paragraph_format.space_after = Pt(10)

    observaciones = _text(getattr(informe, "observaciones_medico", None), "")
    if observaciones:
        observation = document.add_paragraph()
        observation.paragraph_format.space_before = Pt(8)
        observation.paragraph_format.space_after = Pt(8)
        observation.paragraph_format.left_indent = Inches(0.12)
        observation.paragraph_format.right_indent = Inches(0.12)
        shading = OxmlElement("w:shd")
        shading.set(qn("w:fill"), LIGHT_FILL)
        observation._p.get_or_add_pPr().append(shading)
        observation_label = observation.add_run("Observaciones del médico revisor: ")
        _set_run_font(observation_label, size=10, color=ACCENT_DARK, bold=True)
        observation_text = observation.add_run(observaciones)
        _set_run_font(observation_text, size=10, color=TEXT)

    signature = document.add_paragraph()
    signature.paragraph_format.space_before = Pt(8)
    signature.paragraph_format.space_after = Pt(0)
    signature.paragraph_format.line_spacing = 1.05
    signature.paragraph_format.keep_together = True
    _set_paragraph_border_top(signature)
    label = signature.add_run("RESPONSABLES\n")
    _set_run_font(label, size=9, color=ACCENT_DARK, bold=True)
    emitted = signature.add_run(
        f"Especialista: {_full_name(especialista_usuario)}  |  "
        f"Emisión: {_date(getattr(informe, 'fecha_emision', None), True)}"
    )
    _set_run_font(emitted, size=10, color=TEXT)
    if revisor_usuario:
        reviewed = signature.add_run(
            f"\nMédico revisor: {_full_name(revisor_usuario)}  |  "
            f"Revisión: {_date(getattr(informe, 'fecha_revision', None), True)}"
        )
        _set_run_font(reviewed, size=10, color=TEXT)
    elif _text(getattr(informe, "estado_revision", None), "Pendiente") == "Pendiente":
        note_run = signature.add_run("\nValidación del médico solicitante: pendiente.")
        _set_run_font(note_run, size=10, color=MUTED, italic=True)

    document.core_properties.title = f"Informe de imágenes #{informe.informe_id}"
    document.core_properties.subject = _text(orden.tipo_estudio, "Informe clínico")
    document.core_properties.author = "Varnetta - Diagnóstico por Imágenes"
    document.core_properties.keywords = (
        "informe clínico, DICOM, diagnóstico por imágenes"
    )

    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
