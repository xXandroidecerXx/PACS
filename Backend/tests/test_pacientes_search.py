import os
import sys
import unittest
from datetime import date

from flask import Flask


BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from models import Paciente, db  # noqa: E402
from routes.pacientes import pacientes_bp  # noqa: E402


class PacientesSearchTest(unittest.TestCase):
    def setUp(self):
        self.app = Flask(__name__)
        self.app.config.update(
            TESTING=True,
            SQLALCHEMY_DATABASE_URI='sqlite://',
            SQLALCHEMY_TRACK_MODIFICATIONS=False,
        )
        db.init_app(self.app)
        self.app.register_blueprint(pacientes_bp)

        with self.app.app_context():
            db.create_all()
            db.session.add_all([
                Paciente(
                    historia=101,
                    ci='00123456-LP',
                    nombre='Ana Maria',
                    apellido='Perez',
                    fecha_nac=date(1990, 1, 2),
                    sexo='F',
                ),
                Paciente(
                    historia=102,
                    ci='7654321',
                    nombre='Ana',
                    apellido='Flores',
                    fecha_nac=date(1985, 4, 5),
                    sexo='F',
                ),
                Paciente(
                    historia=1201,
                    ci='10-20-SC',
                    nombre='Carlos',
                    apellido='Rojas',
                    fecha_nac=date(1978, 8, 9),
                    sexo='M',
                ),
            ])
            db.session.commit()

        self.client = self.app.test_client()

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()
            db.drop_all()

    def buscar(self, termino):
        response = self.client.get('/api/pacientes', query_string={'q': termino})
        self.assertEqual(response.status_code, 200, response.get_json())
        return response.get_json()['pacientes']

    def test_conserva_el_listado_sin_parametro(self):
        response = self.client.get('/api/pacientes')

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.get_json()['pacientes']), 3)

    def test_busca_historia_clinica_de_forma_exacta(self):
        pacientes = self.buscar('101')

        self.assertEqual([paciente['historia'] for paciente in pacientes], [101])
        self.assertEqual(self.buscar('10'), [])

    def test_busca_ci_normalizando_separadores_mayusculas_y_espacios(self):
        pacientes = self.buscar(' 001.23456 lp ')

        self.assertEqual([paciente['historia'] for paciente in pacientes], [101])
        self.assertEqual(pacientes[0]['ci'], '00123456-LP')

    def test_busca_nombre_y_apellido_parciales(self):
        pacientes = self.buscar('ana')
        self.assertEqual(
            [paciente['historia'] for paciente in pacientes],
            [102, 101],
        )

        pacientes = self.buscar('ana flo')
        self.assertEqual([paciente['historia'] for paciente in pacientes], [102])

    def test_no_interpreta_los_comodines_como_busqueda_general(self):
        self.assertEqual(self.buscar('%'), [])


if __name__ == '__main__':
    unittest.main()
