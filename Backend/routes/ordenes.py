from flask import Blueprint, request, jsonify, send_file
from models import db, OrdenEstudio, Paciente, Medico, Usuario, Estudio, Tecnico
from datetime import date
from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ALIGN_VERTICAL
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
import io

ordenes_bp = Blueprint('ordenes', __name__)

# =============== RUTA GET TODAS LAS ORDENES ===============
@ordenes_bp.route('/api/ordenes', methods=['GET'])
def get_ordenes():
    try:
        ordenes = OrdenEstudio.query.filter_by(estado='Pendiente').all()
        result = []
        for o in ordenes:
            pac = db.session.get(Paciente, o.paciente_id)
            med = db.session.get(Medico, o.medico_id)
            usr_med = db.session.get(Usuario, med.usuario_id) if med else None
            
            result.append({
                "orden_id": o.orden_id,
                "fecha": o.fecha_orden.isoformat(),
                "tipo_estudio": o.tipo_estudio,
                "diagnostico": o.diagnostico_princi,
                "estado": o.estado,
                "paciente": f"{pac.nombre} {pac.apellido}" if pac else "Desconocido",
                "historia": pac.historia if pac else None,
                "ci": pac.ci if pac else None,
                "medico": f"Dr. {usr_med.nombre} {usr_med.apellido}" if usr_med else "Desconocido"
            })
        return jsonify({"success": True, "ordenes": result}), 200
    except Exception as e:
        return jsonify({"success": False, "message": str(e)}), 500

# =============== RUTA POST ORDENES DE ESTUDIO ===============
@ordenes_bp.route('/api/ordenes', methods=['POST'])
def create_orden():
    data = request.json
    try:
        nueva_orden = OrdenEstudio(
            paciente_id=data['paciente_id'],
            medico_id=data['medico_id'],
            tipo_estudio=data['tipo_estudio'],
            diagnostico_princi=data.get('diagnostico_princi', ''),
            estado='Pendiente'
        )
        db.session.add(nueva_orden)
        db.session.commit()
        return jsonify({"success": True, "message": "Cita programada correctamente", "orden_id": nueva_orden.orden_id}), 201
    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": str(e)}), 500

# =============== RUTA POST ESTUDIOS (TÉCNICO) ===============
@ordenes_bp.route('/api/estudios', methods=['POST'])
def create_estudio():
    data = request.get_json(silent=True) or {}
    try:
        try:
            orden_id = int(data.get('orden_id', ''))
        except (TypeError, ValueError):
            return jsonify({"success": False, "message": "orden_id no es valido"}), 400

        # Check si la orden existe y está pendiente
        orden = db.session.get(OrdenEstudio, orden_id)
        if not orden:
            return jsonify({"success": False, "message": "Orden no encontrada"}), 404
        if orden.estado != 'Pendiente':
            return jsonify({
                "success": False,
                "message": f"La orden no está pendiente (estado: {orden.estado})"
            }), 409
        
        technician_id = data.get('tecnico_id')
        # ``id`` mantiene compatibilidad con sesiones creadas antes de exponer
        # el alias explicito ``usuario_id`` en /api/login.
        user_id = data.get('usuario_id', data.get('id'))
        try:
            technician = (
                db.session.get(Tecnico, int(technician_id))
                if technician_id not in (None, '') else None
            )
            technician_by_user = (
                Tecnico.query.filter_by(usuario_id=int(user_id)).first()
                if user_id not in (None, '') else None
            )
        except (TypeError, ValueError):
            return jsonify({
                "success": False,
                "message": "El identificador del tecnico no es valido",
            }), 400

        if (
            technician and technician_by_user
            and technician.tecnico_id != technician_by_user.tecnico_id
        ):
            return jsonify({
                "success": False,
                "message": "tecnico_id y usuario_id no pertenecen al mismo tecnico",
            }), 409
        technician = technician or technician_by_user
        if not technician:
            return jsonify({"success": False, "message": "Técnico no encontrado"}), 404
        tec_id = technician.tecnico_id

        nuevo_estudio = Estudio(
            orden_id=orden.orden_id,
            tecnico_id=tec_id,
            especialista_id=None, # Aún no asignado
            estado='En proceso',
            formato=data.get('formato', ''),
            proyeccion=data.get('proyeccion', ''),
            cama_fact=data.get('camaFact', ''),
            servicio=data.get('servicio', '')
        )
        db.session.add(nuevo_estudio)
        
        # La orden solo pasa a Realizado cuando el DICOM queda almacenado y
        # registrado. El endpoint /api/dicom/upload completa el flujo legacy.
        orden.estado = 'En proceso'

        db.session.commit()
        return jsonify({"success": True, "message": "Estudio guardado correctamente", "estudio_id": nuevo_estudio.estudio_id}), 201
    except Exception as e:
        db.session.rollback()
        return jsonify({"success": False, "message": str(e)}), 500

# =============== RUTA GET ORDEN POR ID ===============
@ordenes_bp.route('/api/ordenes/<int:orden_id>', methods=['GET'])
def get_orden(orden_id):
    orden = db.session.get(OrdenEstudio, orden_id)
    if not orden:
        return jsonify({"success": False, "message": "Orden no encontrada"}), 404

    paciente = db.session.get(Paciente, orden.paciente_id)
    medico = db.session.get(Medico, orden.medico_id)
    usr_med = db.session.get(Usuario, medico.usuario_id)

    hoy = date.today()
    fn = paciente.fecha_nac
    edad = hoy.year - fn.year - ((hoy.month, hoy.day) < (fn.month, fn.day))

    return jsonify({
        "success": True,
        "orden": {
            "orden_id": orden.orden_id,
            "fecha": orden.fecha_orden.isoformat(),
            "tipo_estudio": orden.tipo_estudio,
            "diagnostico": orden.diagnostico_princi,
            "estado": orden.estado
        },
        "paciente": {
            "historia": paciente.historia,
            "nombre": f"{paciente.nombre} {paciente.apellido}",
            "sexo": paciente.sexo,
            "edad": edad,
            "ci": paciente.ci
        },
        "medico": {
            "nombre": f"Dr. {usr_med.nombre} {usr_med.apellido}",
            "consultorio": medico.consultorio
        }
    }), 200

# =============== RUTA GENERAR DOCUMENTO WORD CON DISEÑO ===============
@ordenes_bp.route('/api/ordenes/<int:orden_id>/documento', methods=['GET'])
def descargar_documento_orden(orden_id):
    orden = db.session.get(OrdenEstudio, orden_id)
    if not orden:
        return jsonify({"success": False, "message": "Orden no encontrada"}), 404

    paciente  = db.session.get(Paciente, orden.paciente_id)
    medico    = db.session.get(Medico, orden.medico_id)
    usr_med   = db.session.get(Usuario, medico.usuario_id)

    hoy = date.today()
    fn  = paciente.fecha_nac
    edad = hoy.year - fn.year - ((hoy.month, hoy.day) < (fn.month, fn.day))

    BLUE_DARK   = "1A3A5C"
    BLUE_MID    = "2563A8"
    BLUE_LIGHT  = "D6E4F7"
    GRAY_BG     = "F2F6FB"

    def rgb(hex6):
        return RGBColor(int(hex6[0:2],16), int(hex6[2:4],16), int(hex6[4:6],16))

    def set_cell_bg(cell, hex6):
        tc   = cell._tc
        tcPr = tc.get_or_add_tcPr()
        shd  = OxmlElement('w:shd')
        shd.set(qn('w:val'),   'clear')
        shd.set(qn('w:color'), 'auto')
        shd.set(qn('w:fill'),  hex6)
        tcPr.append(shd)

    def set_cell_borders(cell, color="AABDD4", sz=4):
        tc   = cell._tc
        tcPr = tc.get_or_add_tcPr()
        tcBorders = OxmlElement('w:tcBorders')
        for side in ('top','left','bottom','right'):
            b = OxmlElement(f'w:{side}')
            b.set(qn('w:val'),   'single')
            b.set(qn('w:sz'),    str(sz))
            b.set(qn('w:space'), '0')
            b.set(qn('w:color'), color)
            tcBorders.append(b)
        tcPr.append(tcBorders)

    def set_cell_margins(cell, top=60, bottom=60, left=120, right=120):
        tc    = cell._tc
        tcPr  = tc.get_or_add_tcPr()
        tcMar = OxmlElement('w:tcMar')
        for side, val in [('top',top),('bottom',bottom),('left',left),('right',right)]:
            m = OxmlElement(f'w:{side}')
            m.set(qn('w:w'),    str(val))
            m.set(qn('w:type'), 'dxa')
            tcMar.append(m)
        tcPr.append(tcMar)

    def bold_run(para, text, size=10, color=None, italic=False):
        run = para.add_run(text)
        run.bold  = True
        run.italic = italic
        run.font.size  = Pt(size)
        run.font.name  = "Arial"
        if color: run.font.color.rgb = rgb(color)
        return run

    def normal_run(para, text, size=10, color=None, italic=False):
        run = para.add_run(text)
        run.font.size  = Pt(size)
        run.font.name  = "Arial"
        run.italic = italic
        if color: run.font.color.rgb = rgb(color)
        return run

    def section_row(table, label, ncols, bg=None):
        bg = bg or BLUE_MID
        row = table.add_row()
        cell = row.cells[0].merge(row.cells[ncols-1])
        set_cell_bg(cell, bg)
        set_cell_borders(cell, color="1A3A5C", sz=6)
        set_cell_margins(cell, left=160)
        p = cell.paragraphs[0]
        bold_run(p, "▶  " + label, size=9, color="FFFFFF")
        return row

    def checkbox_row(table, label, value=""):
        row = table.add_row()
        c0, c1 = row.cells[0], row.cells[1]
        set_cell_bg(c0, GRAY_BG)
        set_cell_bg(c1, "FFFFFF")
        for c in (c0, c1):
            set_cell_borders(c)
            set_cell_margins(c, top=50, bottom=50)
        normal_run(c0.paragraphs[0], "☐  " + label, size=9)
        normal_run(c1.paragraphs[0], value, size=9)
        return row

    doc = Document()

    for sec in doc.sections:
        sec.top_margin    = Inches(0.5)
        sec.bottom_margin = Inches(0.5)
        sec.left_margin   = Inches(0.5)
        sec.right_margin  = Inches(0.5)

    # ── 1. TITULO ──────────────────────────────────────────────────────
    t_title = doc.add_table(rows=1, cols=1)
    t_title.alignment = WD_TABLE_ALIGNMENT.CENTER
    t_title.style     = 'Table Grid'
    c = t_title.rows[0].cells[0]
    set_cell_bg(c, BLUE_DARK)
    set_cell_borders(c, color="1A3A5C", sz=8)
    set_cell_margins(c, top=160, bottom=160, left=240, right=240)
    p1 = c.paragraphs[0]
    p1.alignment = WD_ALIGN_PARAGRAPH.CENTER
    bold_run(p1, "SOLICITUD DE EXÁMENES DE LABORATORIO, IMAGENOLOGÍA / GABINETE", size=13, color="FFFFFF")
    p2 = c.add_paragraph()
    p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    bold_run(p2, "Y SERVICIO DE SANGRE SEGURA", size=11, color="A8C8F0")
    p3 = c.add_paragraph()
    p3.alignment = WD_ALIGN_PARAGRAPH.CENTER
    normal_run(p3, "Ley 1152  |  Ministerio de Salud — Bolivia", size=8, color="7BAED4", italic=True)

    doc.add_paragraph()

    # ── 2. DATOS PACIENTE ────────────────────────────────────────────────────
    t_info = doc.add_table(rows=5, cols=5)
    t_info.style = 'Table Grid'
    t_info.alignment = WD_TABLE_ALIGNMENT.CENTER

    def info_label(cell, text):
        set_cell_bg(cell, BLUE_LIGHT)
        set_cell_borders(cell)
        set_cell_margins(cell)
        bold_run(cell.paragraphs[0], text, size=8, color=BLUE_DARK)

    def info_value(cell, text):
        set_cell_bg(cell, "FFFFFF")
        set_cell_borders(cell)
        set_cell_margins(cell)
        normal_run(cell.paragraphs[0], text, size=9)

    def info_header(cell, text):
        set_cell_bg(cell, BLUE_MID)
        set_cell_borders(cell, color="1A3A5C", sz=6)
        set_cell_margins(cell)
        cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
        bold_run(cell.paragraphs[0], text, size=8, color="FFFFFF")

    r0 = t_info.rows[0]
    info_header(r0.cells[0].merge(r0.cells[1]), "RED / MUNICIPIO")
    info_header(r0.cells[2], "ESTABLECIMIENTO")
    info_header(r0.cells[3], "Nº H. CL.")
    info_header(r0.cells[4], "Nº REGISTRO")

    r1 = t_info.rows[1]
    info_value(r1.cells[0].merge(r1.cells[1]), "CERCADO / CERCADO")
    info_value(r1.cells[2], "I.G.B.J.")
    info_value(r1.cells[3], str(paciente.historia))
    info_value(r1.cells[4], str(orden.orden_id))

    r2 = t_info.rows[2]
    info_label(r2.cells[0], "FECHA SOLICITUD:")
    info_value(r2.cells[1], orden.fecha_orden.strftime('%d-%m-%Y'))
    info_label(r2.cells[2], "MÉDICO:")
    info_value(r2.cells[3].merge(r2.cells[4]), f"Dr. {usr_med.nombre} {usr_med.apellido}")

    r3 = t_info.rows[3]
    info_label(r3.cells[0], "NOMBRE:")
    info_value(r3.cells[1], f"{paciente.nombre} {paciente.apellido}")
    info_label(r3.cells[2], "EDAD:")
    info_value(r3.cells[3], str(edad))
    info_label(r3.cells[4], f"SEXO: {paciente.sexo}")

    r4 = t_info.rows[4]
    info_label(r4.cells[0], "DIAGNÓSTICO CLÍNICO PRINCIPAL:")
    info_value(r4.cells[1].merge(r4.cells[4]), orden.diagnostico_princi or "")

    doc.add_paragraph()

    # ── 3. IMAGENOLOGÍA ──────────────────────────────────────────────────────
    t_img = doc.add_table(rows=0, cols=2)
    t_img.style     = 'Table Grid'
    t_img.alignment = WD_TABLE_ALIGNMENT.CENTER
    section_row(t_img, "IMAGENOLOGÍA — SÍRVASE REALIZAR:", 2)

    estudios = [
        ("Ecografía",  ""),
        ("Rayos X",    orden.tipo_estudio if "Rayos" in (orden.tipo_estudio or "") or "Radiografía" in (orden.tipo_estudio or "") else orden.tipo_estudio or ""),
        ("TAC",        ""),
        ("Endoscopía", ""),
    ]
    for label, val in estudios:
        checkbox_row(t_img, label, val)

    r_other = t_img.add_row()
    c_ol, c_or = r_other.cells[0], r_other.cells[1]
    set_cell_bg(c_ol, BLUE_LIGHT); set_cell_borders(c_ol); set_cell_margins(c_ol)
    set_cell_bg(c_or, "FFFFFF");   set_cell_borders(c_or); set_cell_margins(c_or, top=120, bottom=120)
    bold_run(c_ol.paragraphs[0], "Otros estudios:", size=8, color=BLUE_DARK)

    doc.add_paragraph()

    # ── 4. LABORATORIO ───────────────────────────────────────────────────────
    lab_items = [
        "☐ Ácido úrico", "☐ Amilasa", "☐ Alfafetoproteínas (AFP)", "☐ Baciloscopia seriada",
        "☐ Bilirrubinas totales y fracciones", "☐ Coproparasitológico simple",
        "☐ Creatinina sérica", "☐ Electrolitos (Na, K, Cl)", "☐ Examen general de orina",
        "☐ Factor reumatoideo", "☐ Glucemia - Glucosa", "☐ Grupo sanguíneo y Factor Rh",
        "☐ Hemoglobina y hematocrito", "☐ Hemoglobina Glicosilada (HbA1C)", "☐ Hemograma completo",
        "☐ Nitrógeno ureico sérico", "☐ Proteína C reactiva - PCR",
        "☐ Helicobacter pylori", "☐ Prueba rápida VIH", "☐ Sangre oculta en heces (SOH)",
        "☐ Tiempo de protrombina / TPP", "☐ Triglicéridos", "☐ Transaminasas TGP",
        "☐ Transaminasas TGO", "☐ Reacción de Widal", "☐ Urea",
        "☐ Albúmina", "☐ Colesterol", "☐ HDL / LDL / VLDL",
        "☐ Anticuerpos antinucleares (ANA)", "☐ Hemocultivo y pruebas complementarias",
        "☐ Estudio Anatomopatológico de cualquier pieza",
    ]

    t_lab = doc.add_table(rows=0, cols=1)
    t_lab.style     = 'Table Grid'
    t_lab.alignment = WD_TABLE_ALIGNMENT.CENTER
    section_row(t_lab, "LABORATORIO — SÍRVASE REALIZAR:", 1)

    r_lab = t_lab.add_row()
    c_lab = r_lab.cells[0]
    set_cell_bg(c_lab, GRAY_BG)
    set_cell_borders(c_lab)
    set_cell_margins(c_lab, top=80, bottom=80, left=160, right=160)

    for i in range(0, len(lab_items), 3):
        chunk = "    ".join(lab_items[i:i+3])
        p = c_lab.add_paragraph() if i > 0 else c_lab.paragraphs[0]
        normal_run(p, chunk, size=8)

    doc.add_paragraph()

    # ── 5. TRANSFUSIÓN ───────────────────────────────────────────────────────
    t_trans = doc.add_table(rows=0, cols=1)
    t_trans.style = 'Table Grid'
    t_trans.alignment = WD_TABLE_ALIGNMENT.CENTER
    section_row(t_trans, "SERVICIO DE TRANSFUSIÓN", 1)
    r_t = t_trans.add_row()
    c_t = r_t.cells[0]
    set_cell_bg(c_t, GRAY_BG); set_cell_borders(c_t); set_cell_margins(c_t)
    normal_run(c_t.paragraphs[0], "Unidad / Servicio: ______________________    ☐ URGENTE    ☐ PROGRAMADA", size=9)

    doc.add_paragraph()

    # ── 6. FIRMA ─────────────────────────────────────────────────────────────
    t_firma = doc.add_table(rows=1, cols=2)
    t_firma.style = 'Table Grid'
    t_firma.alignment = WD_TABLE_ALIGNMENT.CENTER

    c_sello = t_firma.rows[0].cells[0]
    c_firma = t_firma.rows[0].cells[1]

    for c in (c_sello, c_firma):
        set_cell_bg(c, "FFFFFF")
        set_cell_margins(c, top=300, bottom=200, left=200, right=200)
        tc   = c._tc
        tcPr = tc.get_or_add_tcPr()
        tcB  = OxmlElement('w:tcBorders')
        for side in ('top','left','bottom','right'):
            b = OxmlElement(f'w:{side}')
            b.set(qn('w:val'),   'nil')
            b.set(qn('w:sz'),    '0')
            b.set(qn('w:space'), '0')
            b.set(qn('w:color'), 'auto')
            tcB.append(b)
        tcPr.append(tcB)

    p_sello = c_sello.paragraphs[0]
    p_sello.alignment = WD_ALIGN_PARAGRAPH.CENTER
    normal_run(p_sello, "SELLO", size=8, color="999999", italic=True)

    p_firma = c_firma.paragraphs[0]
    p_firma.alignment = WD_ALIGN_PARAGRAPH.CENTER
    normal_run(p_firma, "\n\n", size=9)
    p_line = c_firma.add_paragraph()
    p_line.alignment = WD_ALIGN_PARAGRAPH.CENTER
    bold_run(p_line, f"Dr. {usr_med.nombre} {usr_med.apellido}", size=10, color=BLUE_DARK)
    p_cargo = c_firma.add_paragraph()
    p_cargo.alignment = WD_ALIGN_PARAGRAPH.CENTER
    normal_run(p_cargo, "Firma y Sello del Médico Solicitante", size=8, color="555555", italic=True)

    p_bar = doc.add_paragraph()
    pPr  = p_bar._p.get_or_add_pPr()
    pBdr = OxmlElement('w:pBdr')
    bot  = OxmlElement('w:bottom')
    bot.set(qn('w:val'),   'single')
    bot.set(qn('w:sz'),    '12')
    bot.set(qn('w:space'), '1')
    bot.set(qn('w:color'), BLUE_DARK)
    pBdr.append(bot)
    pPr.append(pBdr)

    p_footer = doc.add_paragraph()
    p_footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    normal_run(p_footer, "Sistema de Gestión Gastroenterológica  |  I.G.B.J.  |  Red Cercado", size=7, color="888888", italic=True)

    file_stream = io.BytesIO()
    doc.save(file_stream)
    file_stream.seek(0)

    return send_file(
        file_stream,
        as_attachment=True,
        download_name=f"Orden_{orden.orden_id}_{paciente.nombre}_{paciente.apellido}.docx",
        mimetype="application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
