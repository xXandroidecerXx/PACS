from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import inspect

db = SQLAlchemy()

class Usuario(db.Model):
    __tablename__ = 'usuario'
    
    usuario_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    username = db.Column(db.String(100), nullable=False, unique=True)
    password = db.Column(db.String(255), nullable=False)
    nombre = db.Column(db.String(100), nullable=False)
    apellido = db.Column(db.String(100), nullable=False)
    rol = db.Column(db.String(50), nullable=False)
    estado = db.Column(db.Boolean, nullable=False, server_default=db.text('true'))
    creado_en = db.Column(db.DateTime, nullable=False, server_default=db.func.now())
    foto = db.Column(db.Text, nullable=True)

class Paciente(db.Model):
    __tablename__ = 'paciente'
    
    historia = db.Column(db.Integer, primary_key=True, autoincrement=True)
    ci = db.Column(db.String(20), nullable=False, unique=True)
    nombre = db.Column(db.String(100), nullable=False)
    apellido = db.Column(db.String(100), nullable=False)
    fecha_nac = db.Column(db.Date, nullable=False)
    sexo = db.Column(db.String(10), nullable=False)

class Medico(db.Model):
    __tablename__ = 'medico'
    
    medico_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    usuario_id = db.Column(db.Integer, db.ForeignKey('usuario.usuario_id', ondelete='CASCADE'), nullable=False)
    consultorio = db.Column(db.String(50))
    
    # Relación
    usuario = db.relationship('Usuario', backref=db.backref('medico', uselist=False))

class Tecnico(db.Model):
    __tablename__ = 'tecnico'
    
    tecnico_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    usuario_id = db.Column(db.Integer, db.ForeignKey('usuario.usuario_id', ondelete='CASCADE'), nullable=False)

    # Relación
    usuario = db.relationship('Usuario', backref=db.backref('tecnico', uselist=False))

class Especialista(db.Model):
    __tablename__ = 'especialista'
    
    especialista_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    usuario_id = db.Column(db.Integer, db.ForeignKey('usuario.usuario_id', ondelete='CASCADE'), nullable=False)
    especialidad = db.Column(db.String(100), nullable=False)

    # Relación    
    usuario = db.relationship('Usuario', backref=db.backref('especialista', uselist=False))

class OrdenEstudio(db.Model):
    __tablename__ = 'orden_estudio'
    
    orden_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    paciente_id = db.Column(db.Integer, db.ForeignKey('paciente.historia', ondelete='RESTRICT'), nullable=False)
    medico_id = db.Column(db.Integer, db.ForeignKey('medico.medico_id', ondelete='RESTRICT'), nullable=False)
    tipo_estudio = db.Column(db.String(100), nullable=False)
    estado = db.Column(db.String(50), nullable=False)
    fecha_orden = db.Column(db.Date, nullable=False, server_default=db.func.current_date())
    diagnostico_princi = db.Column(db.String(255))

    paciente = db.relationship('Paciente', backref='ordenes_estudio')
    medico = db.relationship('Medico', backref='ordenes_estudio')

class Estudio(db.Model):
    __tablename__ = 'estudio'
    
    estudio_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    orden_id = db.Column(db.Integer, db.ForeignKey('orden_estudio.orden_id', ondelete='RESTRICT'), nullable=False)
    tecnico_id = db.Column(db.Integer, db.ForeignKey('tecnico.tecnico_id', ondelete='RESTRICT'), nullable=False)
    especialista_id = db.Column(db.Integer, db.ForeignKey('especialista.especialista_id', ondelete='RESTRICT'), nullable=True) # Nullable till assigned
    estado = db.Column(db.String(50), nullable=False)
    fecha_estudio = db.Column(db.Date, nullable=False, server_default=db.func.current_date())
    descripcion = db.Column(db.String(500))
    formato = db.Column(db.String(50))
    proyeccion = db.Column(db.String(100))
    cama_fact = db.Column(db.String(100))
    servicio = db.Column(db.String(100))

    orden = db.relationship('OrdenEstudio', backref='estudios')
    tecnico = db.relationship('Tecnico', backref='estudios')
    especialista = db.relationship('Especialista', backref='estudios')

class Radiografia(db.Model):
    __tablename__ = 'radiografia'
    
    radiografia_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    estudio_id = db.Column(db.Integer, db.ForeignKey('estudio.estudio_id', ondelete='CASCADE'), nullable=False)
    ruta_archivo = db.Column(db.String(500), nullable=False)
    prediccion = db.Column(db.String(255))
    proyeccion = db.Column(db.String(100))
    probabilidad = db.Column(db.Integer)

    # Cabeceras DICOM persistidas. Son nullable para mantener compatibilidad con
    # radiografias cargadas antes de incorporar el flujo DICOM automatico.
    dicom_patient_name = db.Column(db.String(255))
    dicom_patient_id = db.Column(db.String(100))
    dicom_birth_date = db.Column(db.Date)
    dicom_sex = db.Column(db.String(16))
    accession_number = db.Column(db.String(100))
    study_instance_uid = db.Column(db.String(128))
    series_instance_uid = db.Column(db.String(128))
    sop_instance_uid = db.Column(db.String(128))
    modality = db.Column(db.String(32))
    dicom_study_date = db.Column(db.Date)
    original_filename = db.Column(db.String(255))
    dicom_sha256 = db.Column(db.String(64))
    file_size = db.Column(db.BigInteger)

    estudio = db.relationship('Estudio', backref=db.backref('radiografias', cascade='all, delete'))

    __table_args__ = (
        db.Index('ux_radiografia_sop_instance_uid', 'sop_instance_uid', unique=True),
        db.Index('ux_radiografia_dicom_sha256', 'dicom_sha256', unique=True),
        db.Index('ix_radiografia_study_instance_uid', 'study_instance_uid'),
    )

class Informe(db.Model):
    __tablename__ = 'informe'
    
    informe_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    # Un estudio solo puede tener un informe final. El bloqueo de la fila del
    # estudio en el endpoint mantiene esta garantia tambien en bases antiguas.
    estudio_id = db.Column(
        db.Integer,
        db.ForeignKey('estudio.estudio_id', ondelete='CASCADE'),
        nullable=False,
        unique=True,
    )
    especialista_id = db.Column(db.Integer, db.ForeignKey('especialista.especialista_id', ondelete='RESTRICT'), nullable=False)
    conclusion = db.Column(db.String(10000))
    # Estructura generada por las herramientas del visor (marcas, textos y
    # mediciones). JSON mantiene los datos reutilizables sin acoplar el modelo
    # a una herramienta DICOM concreta. Es nullable para informes historicos.
    hallazgos = db.Column(db.JSON, nullable=True)
    # El informe pasa por una revision clinica del medico que solicito el
    # estudio. Los valores canonicos son Pendiente, Terminado y Observado.
    # Aprobado se conserva como valor final historico para mantener
    # compatibilidad con las bases existentes, que no usan migraciones Alembic.
    estado_revision = db.Column(
        db.String(30), nullable=False, server_default='Pendiente'
    )
    medico_revisor_id = db.Column(
        db.Integer,
        db.ForeignKey('medico.medico_id', ondelete='RESTRICT'),
        nullable=True,
    )
    observaciones_medico = db.Column(db.Text, nullable=True)
    fecha_emision = db.Column(
        db.DateTime, nullable=False, server_default=db.func.now()
    )
    fecha_revision = db.Column(db.DateTime, nullable=True)
    version = db.Column(db.Integer, nullable=False, server_default='1')
    actualizado_en = db.Column(
        db.DateTime,
        nullable=False,
        server_default=db.func.now(),
        onupdate=db.func.now(),
    )

    estudio = db.relationship('Estudio', backref=db.backref('informe', uselist=False, cascade='all, delete'))
    especialista = db.relationship('Especialista')
    medico_revisor = db.relationship('Medico', foreign_keys=[medico_revisor_id])

class Entrega(db.Model):
    __tablename__ = 'entrega'
    
    entrega_id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    estudio_id = db.Column(db.Integer, db.ForeignKey('estudio.estudio_id', ondelete='RESTRICT'), nullable=False)
    paciente_id = db.Column(db.Integer, db.ForeignKey('paciente.historia', ondelete='RESTRICT'), nullable=False)
    tecnico_id = db.Column(db.Integer, db.ForeignKey('tecnico.tecnico_id', ondelete='RESTRICT'), nullable=False)
    fecha_entrega = db.Column(db.Date, nullable=False, server_default=db.func.current_date())
    entregado_a = db.Column(db.String(255))

    estudio = db.relationship('Estudio', backref='entregas')
    paciente = db.relationship('Paciente', backref='entregas')
    tecnico = db.relationship('Tecnico', backref='entregas_realizadas')


def ensure_database_schema():
    """Crea tablas y agrega columnas faltantes sin depender de Alembic.

    ``create_all`` no altera tablas existentes. Por eso este proyecto, que no
    cuenta con migraciones, necesita una ampliacion idempotente al arrancar.
    Las columnas se agregan de forma compatible y los valores operativos se
    completan antes de que las rutas empiecen a atender solicitudes.
    """
    db.create_all()
    inspector = inspect(db.engine)
    tables = set(inspector.get_table_names())

    if 'radiografia' in tables:
        existing = {
            column['name'] for column in inspector.get_columns('radiografia')
        }
        column_types = {
            'dicom_patient_name': 'VARCHAR(255)',
            'dicom_patient_id': 'VARCHAR(100)',
            'dicom_birth_date': 'DATE',
            'dicom_sex': 'VARCHAR(16)',
            'accession_number': 'VARCHAR(100)',
            'study_instance_uid': 'VARCHAR(128)',
            'series_instance_uid': 'VARCHAR(128)',
            'sop_instance_uid': 'VARCHAR(128)',
            'modality': 'VARCHAR(32)',
            'dicom_study_date': 'DATE',
            'original_filename': 'VARCHAR(255)',
            'dicom_sha256': 'VARCHAR(64)',
            'file_size': 'BIGINT',
        }
        with db.engine.begin() as connection:
            for name, sql_type in column_types.items():
                if name not in existing:
                    connection.exec_driver_sql(
                        f'ALTER TABLE radiografia ADD COLUMN {name} {sql_type}'
                    )

        # Los indices declarados en el modelo no son creados por create_all
        # cuando la tabla ya existia. checkfirst hace seguro cada reinicio.
        for index in Radiografia.__table__.indexes:
            index.create(bind=db.engine, checkfirst=True)

    if 'informe' in tables:
        informe_columns = {
            column['name']: column
            for column in inspector.get_columns('informe')
        }
        if 'hallazgos' not in informe_columns:
            # JSON es nativo en PostgreSQL y usa afinidad JSON/TEXT en SQLite.
            # Al ser nullable, la ampliacion no invalida informes existentes.
            with db.engine.begin() as connection:
                connection.exec_driver_sql(
                    'ALTER TABLE informe ADD COLUMN hallazgos JSON'
                )

        # Ampliacion idempotente del circuito de revision. Se agregan primero
        # como columnas compatibles con datos historicos y luego se completan
        # los valores operativos que no pueden quedar nulos.
        review_column_types = {
            'estado_revision': 'VARCHAR(30)',
            'medico_revisor_id': 'INTEGER',
            'observaciones_medico': 'TEXT',
            'fecha_emision': 'TIMESTAMP',
            'fecha_revision': 'TIMESTAMP',
            'version': 'INTEGER',
            'actualizado_en': 'TIMESTAMP',
        }
        with db.engine.begin() as connection:
            for name, sql_type in review_column_types.items():
                if name not in informe_columns:
                    connection.exec_driver_sql(
                        f'ALTER TABLE informe ADD COLUMN {name} {sql_type}'
                    )
            connection.exec_driver_sql(
                "UPDATE informe SET estado_revision = CASE "
                "WHEN estudio_id IN ("
                "SELECT estudio_id FROM estudio "
                "WHERE estado IN ('Informado', 'Terminado')"
                ") THEN 'Terminado' ELSE 'Pendiente' END "
                'WHERE estado_revision IS NULL'
            )
            connection.exec_driver_sql(
                'UPDATE informe SET version = 1 WHERE version IS NULL'
            )
            connection.exec_driver_sql(
                'UPDATE informe SET fecha_emision = CURRENT_TIMESTAMP '
                'WHERE fecha_emision IS NULL'
            )
            connection.exec_driver_sql(
                'UPDATE informe SET actualizado_en = CURRENT_TIMESTAMP '
                'WHERE actualizado_en IS NULL'
            )

        conclusion_column = informe_columns.get('conclusion')
        conclusion_length = getattr(
            conclusion_column.get('type') if conclusion_column else None,
            'length',
            None,
        )
        if (
            db.engine.dialect.name == 'postgresql'
            and conclusion_length is not None
            and conclusion_length < 10_000
        ):
            # PostgreSQL si aplica el limite de VARCHAR. Ampliarlo es una
            # conversion no destructiva y el chequeo de longitud la vuelve
            # idempotente. SQLite no impone el numero de VARCHAR y no necesita
            # reconstruir la tabla para aceptar conclusiones mas extensas.
            with db.engine.begin() as connection:
                connection.exec_driver_sql(
                    'ALTER TABLE informe '
                    'ALTER COLUMN conclusion TYPE VARCHAR(10000)'
                )
