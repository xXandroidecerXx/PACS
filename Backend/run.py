import os

from flask import Flask
from flask_cors import CORS
from models import db, ensure_database_schema

from routes.auth import auth_bp
from routes.medicos import medicos_bp
from routes.tecnicos import tecnicos_bp
from routes.pacientes import pacientes_bp
from routes.ordenes import ordenes_bp
from routes.dicom import dicom_bp
from routes.especialistas import especialistas_bp
from routes.informes import informes_bp
from monitoring import monitoring_bp, start_monitoring_loop

app = Flask(__name__)
CORS(app)

app.config['SQLALCHEMY_DATABASE_URI'] = os.getenv(
    'DATABASE_URL', 'postgresql://postgres:071503@localhost:5432/gastro'
)
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['MAX_DICOM_FILE_SIZE'] = int(
    os.getenv('MAX_DICOM_FILE_SIZE', str(1024 * 1024 * 1024))
)
app.config['MAX_DICOM_FILES'] = int(os.getenv('MAX_DICOM_FILES', '100'))
# Flask corta solicitudes desproporcionadas antes de que pydicom o el disco las
# procesen. Se deja un margen pequeño para las demás partes del multipart.
app.config['MAX_CONTENT_LENGTH'] = int(os.getenv(
    'MAX_DICOM_REQUEST_SIZE',
    str(
        app.config['MAX_DICOM_FILE_SIZE']
        * min(app.config['MAX_DICOM_FILES'], 10)
        + 1024 * 1024
    ),
))

db.init_app(app)

# Este proyecto no usa Alembic. La ampliacion idempotente debe ejecutarse
# tambien bajo WSGI (al importar la aplicacion), no unicamente en __main__.
with app.app_context():
    ensure_database_schema()

@app.route('/')
def hola_mundo():
    return 'API Backend funcionando y conectada'


@app.errorhandler(413)
def archivo_demasiado_grande(_error):
    return {
        'success': False,
        'message': 'El archivo DICOM supera el tamaño máximo permitido',
    }, 413

app.register_blueprint(auth_bp)
app.register_blueprint(medicos_bp)
app.register_blueprint(tecnicos_bp)
app.register_blueprint(pacientes_bp)
app.register_blueprint(ordenes_bp)
app.register_blueprint(dicom_bp)
app.register_blueprint(especialistas_bp)
app.register_blueprint(informes_bp)
app.register_blueprint(monitoring_bp)

if __name__ == '__main__':
    start_monitoring_loop()
    app.run(debug=True, port=5000, use_reloader=False)
