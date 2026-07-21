import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import date
from urllib.parse import urlsplit

from flask import Flask
from docx import Document
from pydicom.dataset import Dataset, FileDataset
from pydicom.uid import ExplicitVRLittleEndian, SecondaryCaptureImageStorage, generate_uid
from sqlalchemy import inspect, text


BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from models import (  # noqa: E402
    db, ensure_database_schema, Especialista, Estudio, Informe, Medico,
    OrdenEstudio, Paciente, Radiografia, Tecnico, Usuario,
)
from routes import dicom as dicom_routes  # noqa: E402
from routes import auth as auth_routes  # noqa: E402
from routes import informes as informes_routes  # noqa: E402
from routes import ordenes as ordenes_routes  # noqa: E402


def dicom_bytes(
    patient_id,
    accession,
    name='PEREZ^JUAN',
    study_uid=None,
    series_uid=None,
    sop_uid=None,
    without_preamble=False,
):
    file_meta = Dataset()
    file_meta.MediaStorageSOPClassUID = SecondaryCaptureImageStorage
    file_meta.MediaStorageSOPInstanceUID = sop_uid or generate_uid()
    file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    dataset = FileDataset(None, {}, file_meta=file_meta, preamble=b'\0' * 128)
    dataset.SOPClassUID = SecondaryCaptureImageStorage
    dataset.SOPInstanceUID = file_meta.MediaStorageSOPInstanceUID
    dataset.StudyInstanceUID = study_uid or generate_uid()
    dataset.SeriesInstanceUID = series_uid or generate_uid()
    dataset.PatientName = name
    dataset.PatientID = patient_id
    dataset.PatientBirthDate = '19900102'
    dataset.PatientSex = 'M'
    dataset.AccessionNumber = str(accession)
    dataset.StudyDate = '20260717'
    dataset.Modality = 'DX'
    dataset.ViewPosition = 'AP'
    dataset.StudyDescription = 'Radiografia de torax'
    dataset.BodyPartExamined = 'CHEST'
    dataset.InstitutionalDepartmentName = 'Imagenologia'
    stream = io.BytesIO()
    dataset.save_as(stream, enforce_file_format=True)
    content = stream.getvalue()
    return content[132:] if without_preamble else content


class DicomFlowTest(unittest.TestCase):
    def setUp(self):
        self.storage = tempfile.mkdtemp(prefix='dicom-test-')
        dicom_routes.UPLOAD_FOLDER = self.storage
        self.app = Flask(__name__)
        self.app.config.update(
            TESTING=True,
            SQLALCHEMY_DATABASE_URI='sqlite://',
            SQLALCHEMY_TRACK_MODIFICATIONS=False,
        )
        db.init_app(self.app)
        self.app.register_blueprint(dicom_routes.dicom_bp)
        self.app.register_blueprint(informes_routes.informes_bp)
        self.app.register_blueprint(auth_routes.auth_bp)
        self.app.register_blueprint(ordenes_routes.ordenes_bp)
        with self.app.app_context():
            ensure_database_schema()
            medic_user = Usuario(
                username='med', password='x', nombre='Ana', apellido='Medica', rol='Medico'
            )
            tech_user = Usuario(
                username='tec', password='x', nombre='Tania', apellido='Tecnica', rol='Tecnico'
            )
            specialist_user = Usuario(
                username='esp', password='x', nombre='Elena', apellido='Especialista',
                rol='Especialista',
            )
            other_medic_user = Usuario(
                username='med2', password='x', nombre='Mario', apellido='Ajeno',
                rol='Medico',
            )
            other_specialist_user = Usuario(
                username='esp2', password='x', nombre='Eva', apellido='Ajena',
                rol='Especialista',
            )
            admin_user = Usuario(
                username='admin', password='x', nombre='Ada',
                apellido='Administradora', rol='Admin',
            )
            db.session.add_all([
                medic_user,
                tech_user,
                specialist_user,
                other_medic_user,
                other_specialist_user,
                admin_user,
            ])
            db.session.flush()
            medic = Medico(usuario_id=medic_user.usuario_id)
            other_medic = Medico(usuario_id=other_medic_user.usuario_id)
            technician = Tecnico(usuario_id=tech_user.usuario_id)
            specialist = Especialista(
                usuario_id=specialist_user.usuario_id, especialidad='Imagenologia'
            )
            other_specialist = Especialista(
                usuario_id=other_specialist_user.usuario_id,
                especialidad='Imagenologia',
            )
            patient = Paciente(
                ci='CI-1', nombre='Juan', apellido='Perez',
                fecha_nac=date(1990, 1, 2), sexo='Masculino',
            )
            other = Paciente(
                ci='CI-2', nombre='Maria', apellido='Lopez',
                fecha_nac=date(1990, 1, 2), sexo='Femenino',
            )
            db.session.add_all([
                medic,
                other_medic,
                technician,
                specialist,
                other_specialist,
                patient,
                other,
            ])
            db.session.flush()
            order = OrdenEstudio(
                paciente_id=patient.historia, medico_id=medic.medico_id,
                tipo_estudio='Rayos X', estado='Pendiente',
            )
            db.session.add(order)
            db.session.commit()
            self.order_id = order.orden_id
            self.tech_id = technician.tecnico_id
            self.tech_user_id = tech_user.usuario_id
            self.medic_user_id = medic_user.usuario_id
            self.other_medic_user_id = other_medic_user.usuario_id
            self.specialist_user_id = specialist_user.usuario_id
            self.other_specialist_user_id = other_specialist_user.usuario_id
            self.admin_user_id = admin_user.usuario_id
            self.other_ci = other.ci

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()
            db.drop_all()
        shutil.rmtree(self.storage)

    def test_analyze_and_atomic_register(self):
        payload = dicom_bytes('CI-1', self.order_id)
        client = self.app.test_client()
        analyzed = client.post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(payload), 'original.dcm')},
            content_type='multipart/form-data',
        )
        self.assertEqual(analyzed.status_code, 200, analyzed.get_json())
        self.assertEqual(analyzed.get_json()['match']['level'], 'exact')

        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (io.BytesIO(payload), 'original.dcm'),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        with self.app.app_context():
            self.assertEqual(db.session.get(OrdenEstudio, self.order_id).estado, 'Realizado')
            image = Radiografia.query.one()
            self.assertEqual(len(image.dicom_sha256), 64)
            self.assertEqual(image.original_filename, 'original.dcm')
            self.assertTrue(image.ruta_archivo.startswith(
                f'estudio_{image.estudio_id}/serie_'
            ))
            self.assertEqual(
                os.path.basename(image.ruta_archivo),
                f'{image.sop_instance_uid}.dcm',
            )
            self.assertTrue(os.path.isfile(os.path.join(self.storage, image.ruta_archivo)))

    def test_analyze_matches_ci_without_accession_and_normalizes_separators(self):
        payload = dicom_bytes('ci 1', '', '')
        response = self.app.test_client().post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(payload), 'ci-only.dcm')},
            content_type='multipart/form-data',
        )
        body = response.get_json()

        self.assertEqual(response.status_code, 200, body)
        self.assertEqual(body['match']['level'], 'exact')
        self.assertEqual(body['match']['recommended_order_id'], self.order_id)
        self.assertTrue(body['match']['auto_select_allowed'])
        self.assertIn('PatientID coincide con el CI', body['match']['reasons'])

        partial = self.app.test_client().post(
            '/api/dicom/analyze',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI', '', 'PERSONA^DESCONOCIDA')),
                    'ci-partial.dcm',
                )
            },
            content_type='multipart/form-data',
        ).get_json()
        self.assertEqual(partial['match']['level'], 'none')
        self.assertEqual(partial['candidates'], [])

    def test_analyze_proposes_unique_name_only_match_for_confirmation(self):
        payload = dicom_bytes('UNKNOWN', '', 'PEREZ^JUAN')
        response = self.app.test_client().post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(payload), 'name-only.dcm')},
            content_type='multipart/form-data',
        )
        body = response.get_json()

        self.assertEqual(response.status_code, 200, body)
        self.assertEqual(body['match']['level'], 'suggestion')
        self.assertEqual(body['match']['recommended_order_id'], self.order_id)
        self.assertFalse(body['match']['auto_select_allowed'])
        self.assertTrue(body['match']['requires_confirmation'])
        self.assertEqual([item['orden_id'] for item in body['candidates']], [self.order_id])

    def test_strong_identifier_conflict_is_not_confirmable(self):
        payload = dicom_bytes(self.other_ci, self.order_id, 'LOPEZ^MARIA')
        response = self.app.test_client().post(
            '/api/dicom/register',
            data={
                'file': (io.BytesIO(payload), 'conflict.dcm'),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
                'confirm_mismatch': 'true',
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(response.status_code, 409, response.get_json())
        self.assertTrue(response.get_json()['validation']['blocked'])

    def test_invalid_file_is_rejected_without_side_effects(self):
        response = self.app.test_client().post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(b'not-a-dicom'), 'fake.dcm')},
            content_type='multipart/form-data',
        )
        self.assertEqual(response.status_code, 422, response.get_json())
        with self.app.app_context():
            self.assertEqual(Radiografia.query.count(), 0)
        self.assertEqual(os.listdir(self.storage), [])

    def test_weak_match_requires_explicit_confirmation(self):
        payload = dicom_bytes('UNKNOWN', '', 'PERSONA^DESCONOCIDA')
        client = self.app.test_client()
        unconfirmed = client.post(
            '/api/dicom/register',
            data={
                'file': (io.BytesIO(payload), 'weak.dcm'),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(unconfirmed.status_code, 409, unconfirmed.get_json())
        self.assertTrue(unconfirmed.get_json()['requires_confirmation'])

        confirmed = client.post(
            '/api/dicom/register',
            data={
                'file': (io.BytesIO(payload), 'weak.dcm'),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
                'confirm_mismatch': 'true',
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(confirmed.status_code, 201, confirmed.get_json())

    def test_padded_accession_and_technical_metadata_are_supported(self):
        payload = dicom_bytes('CI-1', str(self.order_id).zfill(6))
        analyzed = self.app.test_client().post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(payload), 'padded.dcm')},
            content_type='multipart/form-data',
        )
        body = analyzed.get_json()
        self.assertEqual(analyzed.status_code, 200, body)
        self.assertEqual(body['match']['level'], 'exact')
        self.assertEqual(body['match']['recommended_order_id'], self.order_id)
        self.assertEqual(body['metadata']['view_position'], 'AP')
        self.assertEqual(
            body['metadata']['institutional_department_name'], 'Imagenologia'
        )

    def test_registers_multiple_series_as_one_study(self):
        study_uid = generate_uid()
        first = dicom_bytes(
            'CI-1', self.order_id, study_uid=study_uid, series_uid=generate_uid()
        )
        second = dicom_bytes(
            'ci 1', self.order_id, study_uid=study_uid, series_uid=generate_uid()
        )
        response = self.app.test_client().post(
            '/api/dicom/register',
            data={
                'files': [
                    (io.BytesIO(first), 'serie-1.dcm'),
                    (io.BytesIO(second), 'serie-2.dcm'),
                ],
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        body = response.get_json()
        self.assertEqual(response.status_code, 201, body)
        self.assertEqual(body['cantidad_imagenes'], 2)
        self.assertEqual(body['resumen']['cantidad_series'], 2)
        self.assertEqual(len(body['radiografias']), 2)
        registration_url = body['radiografias'][0]['url']
        parsed_registration_url = urlsplit(registration_url)
        self.assertEqual(parsed_registration_url.scheme, '')
        self.assertEqual(parsed_registration_url.netloc, '')
        self.assertEqual(parsed_registration_url.path, '/wado')
        self.assertIn('requestType=WADO', parsed_registration_url.query)
        with self.app.app_context():
            self.assertEqual(Estudio.query.count(), 1)
            self.assertEqual(Radiografia.query.count(), 2)
            self.assertEqual(db.session.get(OrdenEstudio, self.order_id).estado, 'Realizado')
            images = Radiografia.query.order_by(Radiografia.radiografia_id).all()
            self.assertEqual(
                len({os.path.dirname(image.ruta_archivo) for image in images}),
                2,
            )
            self.assertTrue(all(
                image.ruta_archivo.startswith(f'estudio_{image.estudio_id}/serie_')
                for image in images
            ))
            stored_files = [
                os.path.join(root, filename)
                for root, _directories, filenames in os.walk(self.storage)
                for filename in filenames
            ]
            self.assertEqual(len(stored_files), 2)

    def test_same_original_filename_does_not_conflict(self):
        study_uid = generate_uid()
        series_uid = generate_uid()
        payloads = [
            dicom_bytes(
                'CI-1', self.order_id, study_uid=study_uid, series_uid=series_uid
            ),
            dicom_bytes(
                'CI-1', self.order_id, study_uid=study_uid, series_uid=series_uid
            ),
        ]
        response = self.app.test_client().post(
            '/api/dicom/register',
            data={
                'files': [
                    (io.BytesIO(payloads[0]), 'radiografia.dcm'),
                    (io.BytesIO(payloads[1]), 'radiografia.dcm'),
                ],
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )

        self.assertEqual(response.status_code, 201, response.get_json())
        with self.app.app_context():
            images = Radiografia.query.order_by(Radiografia.radiografia_id).all()
            self.assertEqual(
                [image.original_filename for image in images],
                ['radiografia.dcm', 'radiografia.dcm'],
            )
            self.assertEqual(len({image.ruta_archivo for image in images}), 2)
            self.assertEqual(
                len({os.path.dirname(image.ruta_archivo) for image in images}),
                1,
            )

    def test_reused_sop_uid_with_different_content_has_actionable_message(self):
        sop_uid = generate_uid()
        study_uid = generate_uid()
        first = dicom_bytes(
            'CI-1', self.order_id, study_uid=study_uid,
            series_uid=generate_uid(), sop_uid=sop_uid,
        )
        second = dicom_bytes(
            'CI-1', self.order_id, study_uid=study_uid,
            series_uid=generate_uid(), sop_uid=sop_uid,
        )
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (io.BytesIO(first), 'radiografia.dcm'),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())

        analyzed = client.post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(second), 'radiografia.dcm')},
            content_type='multipart/form-data',
        )
        body = analyzed.get_json()
        self.assertEqual(analyzed.status_code, 200, body)
        self.assertTrue(body['match']['blocking'])
        self.assertFalse(body['identification_match']['blocking'])
        self.assertEqual(body['duplicate']['conflict_kind'], 'reused_sop_instance_uid')
        self.assertFalse(body['duplicate']['same_content'])
        self.assertIn('metadatos o contenido distintos', body['duplicate']['reason'])
        self.assertIn('UID nuevos', body['duplicate']['reason'])

        uploaded = client.post(
            '/api/dicom/upload',
            data={
                'file': (io.BytesIO(second), 'radiografia.dcm'),
                'estudio_id': str(registered.get_json()['estudio_id']),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(uploaded.status_code, 409, uploaded.get_json())
        self.assertIn('metadatos o contenido distintos', uploaded.get_json()['message'])
        self.assertIn('UID nuevos', uploaded.get_json()['message'])

    def test_wado_keeps_support_for_legacy_flat_storage(self):
        payload = dicom_bytes('CI-1', self.order_id)
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (io.BytesIO(payload), 'legacy.dcm'),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())

        with self.app.app_context():
            image = Radiografia.query.one()
            nested_path = os.path.join(self.storage, image.ruta_archivo)
            legacy_filename = os.path.basename(image.ruta_archivo)
            os.replace(nested_path, os.path.join(self.storage, legacy_filename))
            image.ruta_archivo = legacy_filename
            object_uid = image.sop_instance_uid
            db.session.commit()

        response = client.get(
            f'/wado?requestType=WADO&objectUID={object_uid}'
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_data(), payload)
        response.close()

    def test_invalid_second_file_rolls_back_entire_batch(self):
        valid = dicom_bytes('CI-1', self.order_id)
        response = self.app.test_client().post(
            '/api/dicom/register',
            data={
                'files': [
                    (io.BytesIO(valid), 'valido.dcm'),
                    (io.BytesIO(b'not-a-dicom'), 'invalido.dcm'),
                ],
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        body = response.get_json()
        self.assertEqual(response.status_code, 422, body)
        self.assertEqual(body['failed_file']['index'], 1)
        self.assertEqual(body['failed_file']['filename'], 'invalido.dcm')
        with self.app.app_context():
            self.assertEqual(Estudio.query.count(), 0)
            self.assertEqual(Radiografia.query.count(), 0)
            self.assertEqual(db.session.get(OrdenEstudio, self.order_id).estado, 'Pendiente')
        self.assertEqual(os.listdir(self.storage), [])

    def test_mixed_study_instance_uids_are_rejected(self):
        first = dicom_bytes('CI-1', self.order_id)
        second = dicom_bytes('CI-1', self.order_id)
        response = self.app.test_client().post(
            '/api/dicom/register',
            data={
                'files': [
                    (io.BytesIO(first), 'estudio-1.dcm'),
                    (io.BytesIO(second), 'estudio-2.dcm'),
                ],
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(response.status_code, 409, response.get_json())
        self.assertTrue(response.get_json()['batch_validation']['blocked'])
        with self.app.app_context():
            self.assertEqual(Estudio.query.count(), 0)
            self.assertEqual(Radiografia.query.count(), 0)

    def test_dicom_without_preamble_is_accepted_after_structural_validation(self):
        payload = dicom_bytes(
            'CI-1', self.order_id, without_preamble=True
        )
        response = self.app.test_client().post(
            '/api/dicom/analyze',
            data={'file': (io.BytesIO(payload), 'sin-preambulo.dcm')},
            content_type='multipart/form-data',
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertTrue(response.get_json()['metadata']['sop_class_uid'])

    def test_specialist_listing_contains_all_images_and_report_is_unique(self):
        study_uid = generate_uid()
        payloads = [
            dicom_bytes('CI-1', self.order_id, study_uid=study_uid),
            dicom_bytes('CI-1', self.order_id, study_uid=study_uid),
        ]
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'files': [
                    (io.BytesIO(payloads[0]), 'uno.dcm'),
                    (io.BytesIO(payloads[1]), 'dos.dcm'),
                ],
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']

        pending = client.get(
            f'/api/estudios/pendientes-informe?usuario_id={self.specialist_user_id}'
        )
        body = pending.get_json()
        self.assertEqual(pending.status_code, 200, body)
        self.assertEqual(body['cantidad'], 1)
        self.assertEqual(body['estudios'][0]['historia'], 1)
        self.assertEqual(body['estudios'][0]['estado_ui'], 'Pendiente de informe')
        self.assertEqual(body['estudios'][0]['cantidad_imagenes'], 2)
        self.assertEqual(len(body['estudios'][0]['radiografias']), 2)
        wado_url = body['estudios'][0]['radiografias'][0]['wado_url']
        self.assertIn('requestType=WADO', wado_url)
        parsed_wado = urlsplit(wado_url)
        self.assertEqual(parsed_wado.scheme, '')
        self.assertEqual(parsed_wado.netloc, '')
        self.assertEqual(parsed_wado.path, '/wado')
        dicom_response = client.get(f'{parsed_wado.path}?{parsed_wado.query}')
        self.assertEqual(dicom_response.status_code, 200)
        self.assertEqual(dicom_response.mimetype, 'application/dicom')
        dicom_data = dicom_response.get_data()
        dicom_response.close()
        self.assertEqual(dicom_data, payloads[0])

        report_data = {
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Sin hallazgos agudos.',
        }
        created = client.post('/api/informes', json=report_data)
        self.assertEqual(created.status_code, 201, created.get_json())
        report_id = created.get_json()['informe_id']
        duplicated = client.post('/api/informes', json=report_data)
        self.assertEqual(duplicated.status_code, 409, duplicated.get_json())
        with self.app.app_context():
            self.assertEqual(Informe.query.count(), 1)

        all_studies = client.get(
            '/api/estudios/pendientes-informe?estado=todos'
            f'&usuario_id={self.specialist_user_id}'
        )
        all_body = all_studies.get_json()
        self.assertEqual(all_studies.status_code, 200, all_body)
        self.assertEqual(
            all_body['estudios'][0]['estado_ui'],
            'Pendiente de revisión médica',
        )
        self.assertEqual(all_body['estudios'][0]['informe']['conclusion'], 'Sin hallazgos agudos.')

        forbidden_word = client.get(
            f'/api/informes/{report_id}/word?usuario_id={self.other_specialist_user_id}'
        )
        self.assertEqual(forbidden_word.status_code, 403, forbidden_word.get_json())
        specialist_word = client.get(
            f'/api/informes/{report_id}/word?usuario_id={self.specialist_user_id}'
        )
        self.assertEqual(specialist_word.status_code, 200)
        self.assertEqual(
            specialist_word.mimetype,
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        )
        self.assertTrue(specialist_word.get_data().startswith(b'PK'))
        word_document = Document(io.BytesIO(specialist_word.get_data()))
        document_text = '\n'.join(
            paragraph.text for paragraph in word_document.paragraphs
        )
        self.assertIn('INFORME DE DIAGNÓSTICO POR IMÁGENES', document_text)
        self.assertIn('Sin hallazgos agudos.', document_text)
        doctor_word = client.get(
            f'/api/informes/{report_id}/word?usuario_id={self.medic_user_id}'
        )
        self.assertEqual(doctor_word.status_code, 200)

    def test_medical_review_workflow_is_persisted_and_authorized(self):
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI-1', self.order_id)),
                    'revision.dcm',
                ),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']
        radiografia_id = registered.get_json()['radiografias'][0]['radiografia_id']
        finding = {
            'id': 'mark-1',
            'tipo': 'longitud',
            'radiografia_id': radiografia_id,
            'valor': 12.5,
        }

        created = client.post('/api/informes', json={
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Conclusión inicial.',
            'hallazgos': [finding],
        })
        created_body = created.get_json()
        self.assertEqual(created.status_code, 201, created_body)
        report_id = created_body['informe_id']
        self.assertEqual(created_body['informe']['estado_revision'], 'Pendiente')
        self.assertEqual(created_body['informe']['version'], 1)
        with self.app.app_context():
            report = db.session.get(Informe, report_id)
            self.assertEqual(report.estado_revision, 'Pendiente')
            self.assertEqual(report.estudio.estado, 'PendienteRevision')

        pending = client.get(
            f'/api/medicos/{self.medic_user_id}/informes?estado=pendiente'
        )
        pending_body = pending.get_json()
        self.assertEqual(pending.status_code, 200, pending_body)
        self.assertEqual(pending_body['cantidad'], 1)
        self.assertEqual(pending_body['informes'][0]['informe_id'], report_id)
        self.assertEqual(
            pending_body['informes'][0]['estudio']['paciente'],
            'Juan Perez',
        )
        other_doctor_inbox = client.get(
            f'/api/medicos/{self.other_medic_user_id}/informes?estado=todos'
        )
        self.assertEqual(other_doctor_inbox.status_code, 200)
        self.assertEqual(other_doctor_inbox.get_json()['cantidad'], 0)

        unauthorized = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.other_medic_user_id,
                'decision': 'aprobar',
            },
        )
        self.assertEqual(unauthorized.status_code, 403, unauthorized.get_json())
        missing_comment = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.medic_user_id,
                'decision': 'observar',
            },
        )
        self.assertEqual(missing_comment.status_code, 400, missing_comment.get_json())

        medical_revision = 'Conclusión ajustada por el médico antes de devolver.'
        observed = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.medic_user_id,
                'decision': 'observar',
                'observaciones': 'Precisar la localización del hallazgo.',
                'conclusion': medical_revision,
            },
        )
        observed_body = observed.get_json()
        self.assertEqual(observed.status_code, 200, observed_body)
        self.assertEqual(observed_body['informe']['estado_revision'], 'Observado')
        self.assertEqual(observed_body['informe']['conclusion'], medical_revision)
        self.assertEqual(observed_body['informe']['version'], 2)
        self.assertEqual(observed_body['estudio']['estado'], 'Observado')
        self.assertEqual(
            observed_body['informe']['observaciones_medico'],
            'Precisar la localización del hallazgo.',
        )

        wrong_author = client.put(f'/api/informes/{report_id}', json={
            'usuario_id': self.other_specialist_user_id,
            'conclusion': 'Cambio no autorizado.',
        })
        self.assertEqual(wrong_author.status_code, 403, wrong_author.get_json())

        resent = client.put(f'/api/informes/{report_id}', json={
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Conclusión corregida con localización.',
            # Al omitir hallazgos se conserva la estructura ya almacenada.
        })
        resent_body = resent.get_json()
        self.assertEqual(resent.status_code, 200, resent_body)
        self.assertEqual(resent_body['informe']['estado_revision'], 'Pendiente')
        self.assertEqual(resent_body['informe']['version'], 3)
        self.assertEqual(resent_body['informe']['hallazgos'], [finding])
        self.assertEqual(resent_body['estudio']['estado'], 'PendienteRevision')

        finished = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.medic_user_id,
                # El alias aprobar sigue siendo aceptado, pero toda nueva
                # decision final se persiste como Terminado.
                'decision': 'aprobar',
            },
        )
        finished_body = finished.get_json()
        self.assertEqual(finished.status_code, 200, finished_body)
        self.assertEqual(finished_body['informe']['estado_revision'], 'Terminado')
        self.assertEqual(finished_body['estudio']['estado'], 'Terminado')
        self.assertEqual(
            finished_body['informe']['observaciones_medico'],
            'Precisar la localización del hallazgo.',
        )

        repeated = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.medic_user_id,
                'decision': 'observar',
                'observaciones': 'Intento tardío.',
            },
        )
        self.assertEqual(repeated.status_code, 409, repeated.get_json())
        finished_inbox = client.get(
            f'/api/informes/medico/{self.medic_user_id}?estado=terminado'
        )
        self.assertEqual(finished_inbox.status_code, 200)
        self.assertEqual(finished_inbox.get_json()['cantidad'], 1)
        compatible_inbox = client.get(
            f'/api/informes/medico/{self.medic_user_id}?estado=aprobado'
        )
        self.assertEqual(compatible_inbox.status_code, 200)
        self.assertEqual(compatible_inbox.get_json()['cantidad'], 1)
        with self.app.app_context():
            persisted = db.session.get(Informe, report_id)
            self.assertEqual(persisted.estado_revision, 'Terminado')
            self.assertEqual(persisted.version, 3)
            self.assertEqual(
                persisted.conclusion,
                'Conclusión corregida con localización.',
            )
            self.assertIsNotNone(persisted.medico_revisor_id)
            self.assertIsNotNone(persisted.fecha_revision)
            self.assertIsNotNone(persisted.actualizado_en)

    def test_requesting_doctor_edits_draft_and_finishes_with_legacy_filters(self):
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI-1', self.order_id)),
                    'edicion-medica.dcm',
                ),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']
        radiografia_id = registered.get_json()['radiografias'][0]['radiografia_id']

        created = client.post('/api/informes', json={
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Borrador emitido por la especialista.',
        })
        self.assertEqual(created.status_code, 201, created.get_json())
        report_id = created.get_json()['informe_id']

        empty_edit = client.patch(
            f'/api/informes/{report_id}/edicion-medica',
            json={'usuario_id': self.medic_user_id},
        )
        self.assertEqual(empty_edit.status_code, 400, empty_edit.get_json())
        foreign_edit = client.patch(
            f'/api/informes/{report_id}/edicion-medica',
            json={
                'usuario_id': self.other_medic_user_id,
                'conclusion': 'Cambio no autorizado.',
            },
        )
        self.assertEqual(foreign_edit.status_code, 403, foreign_edit.get_json())
        foreign_finish = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.other_medic_user_id,
                'decision': 'terminar',
            },
        )
        self.assertEqual(foreign_finish.status_code, 403, foreign_finish.get_json())

        medical_finding = {
            'id': 'medical-mark-1',
            'tipo': 'anotacion',
            'radiografia_id': radiografia_id,
            'texto': 'Hallazgo ajustado durante la revision medica.',
        }
        edited = client.patch(
            f'/api/informes/{report_id}/edicion-medica',
            json={
                'usuario_id': self.medic_user_id,
                'conclusion': 'Borrador ajustado por el medico solicitante.',
                'hallazgos': [medical_finding],
            },
        )
        edited_body = edited.get_json()
        self.assertEqual(edited.status_code, 200, edited_body)
        self.assertEqual(edited_body['informe']['estado_revision'], 'Pendiente')
        self.assertEqual(edited_body['informe']['version'], 2)
        self.assertEqual(edited_body['informe']['hallazgos'], [medical_finding])
        self.assertEqual(edited_body['estudio']['estado'], 'PendienteRevision')

        final_conclusion = 'Conclusion definitiva confirmada por el medico.'
        final_finding = {
            **medical_finding,
            'texto': 'Hallazgo definitivo confirmado en el visor compartido.',
        }
        finished = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.medic_user_id,
                'decision': 'terminar',
                'observaciones': '',
                'conclusion': final_conclusion,
                'hallazgos': [final_finding],
            },
        )
        finished_body = finished.get_json()
        self.assertEqual(finished.status_code, 200, finished_body)
        self.assertEqual(finished_body['informe']['estado_revision'], 'Terminado')
        self.assertEqual(finished_body['informe']['conclusion'], final_conclusion)
        self.assertEqual(finished_body['informe']['hallazgos'], [final_finding])
        self.assertEqual(finished_body['informe']['version'], 3)
        self.assertEqual(finished_body['estudio']['estado'], 'Terminado')

        late_edit = client.patch(
            f'/api/informes/{report_id}/edicion-medica',
            json={
                'usuario_id': self.medic_user_id,
                'conclusion': 'Intento posterior al cierre.',
            },
        )
        self.assertEqual(late_edit.status_code, 409, late_edit.get_json())
        with self.app.app_context():
            persisted = db.session.get(Informe, report_id)
            self.assertEqual(persisted.conclusion, final_conclusion)
            self.assertEqual(persisted.hallazgos, [final_finding])
            self.assertEqual(persisted.estado_revision, 'Terminado')
            self.assertEqual(persisted.estudio.estado, 'Terminado')
            self.assertEqual(
                persisted.medico_revisor.usuario_id,
                self.medic_user_id,
            )

            # Simula un resultado final creado antes del estado Terminado.
            persisted.estado_revision = 'Aprobado'
            persisted.estudio.estado = 'Informado'
            db.session.commit()

        legacy_medical_filter = client.get(
            f'/api/informes/medico/{self.medic_user_id}?estado=terminado'
        )
        self.assertEqual(legacy_medical_filter.status_code, 200)
        self.assertEqual(legacy_medical_filter.get_json()['cantidad'], 1)
        self.assertEqual(
            legacy_medical_filter.get_json()['informes'][0]['estado_revision'],
            'Aprobado',
        )
        legacy_admin_filter = client.get(
            f'/api/admin/informes?usuario_id={self.admin_user_id}&estado=terminado'
        )
        self.assertEqual(legacy_admin_filter.status_code, 200)
        self.assertEqual(legacy_admin_filter.get_json()['cantidad'], 1)
        legacy_specialist_filter = client.get(
            '/api/estudios/pendientes-informe?estado=terminado'
            f'&usuario_id={self.specialist_user_id}'
        )
        self.assertEqual(legacy_specialist_filter.status_code, 200)
        self.assertEqual(legacy_specialist_filter.get_json()['cantidad'], 1)
        self.assertEqual(
            legacy_specialist_filter.get_json()['estudios'][0]['estado_ui'],
            'Terminado por el médico',
        )

    def test_report_privacy_uses_author_requesting_doctor_and_admin_identity(self):
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI-1', self.order_id)),
                    'privado.dcm',
                ),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']

        missing_identity = client.get('/api/estudios/pendientes-informe')
        self.assertEqual(missing_identity.status_code, 400)
        shared_unreported = client.get(
            '/api/estudios/pendientes-informe?estado=todos'
            f'&usuario_id={self.other_specialist_user_id}'
        )
        self.assertEqual(shared_unreported.status_code, 200)
        self.assertEqual(shared_unreported.get_json()['cantidad'], 1)

        created = client.post('/api/informes', json={
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Informe clínico privado.',
        })
        self.assertEqual(created.status_code, 201, created.get_json())
        created_body = created.get_json()
        report_id = created_body['informe_id']
        self.assertEqual(
            created_body['destinatario_medico']['usuario_id'],
            self.medic_user_id,
        )

        author_studies = client.get(
            '/api/estudios/pendientes-informe?estado=todos'
            f'&usuario_id={self.specialist_user_id}'
        )
        foreign_studies = client.get(
            '/api/estudios/pendientes-informe?estado=todos'
            f'&usuario_id={self.other_specialist_user_id}'
        )
        admin_studies = client.get(
            '/api/estudios/pendientes-informe?estado=todos'
            f'&usuario_id={self.admin_user_id}'
        )
        self.assertEqual(author_studies.get_json()['cantidad'], 1)
        self.assertEqual(foreign_studies.get_json()['cantidad'], 0)
        self.assertEqual(admin_studies.get_json()['cantidad'], 1)

        permitted_users = (
            self.specialist_user_id,
            self.medic_user_id,
            self.admin_user_id,
        )
        for usuario_id in permitted_users:
            detail = client.get(
                f'/api/informes/{report_id}?usuario_id={usuario_id}'
            )
            self.assertEqual(detail.status_code, 200, detail.get_json())
        for usuario_id in (
            self.other_specialist_user_id,
            self.other_medic_user_id,
        ):
            detail = client.get(
                f'/api/informes/{report_id}?usuario_id={usuario_id}'
            )
            self.assertEqual(detail.status_code, 403, detail.get_json())
            study_detail = client.get(
                f'/api/estudios/{study_id}?usuario_id={usuario_id}'
            )
            self.assertEqual(study_detail.status_code, 403, study_detail.get_json())

        admin_list = client.get(
            f'/api/admin/informes?usuario_id={self.admin_user_id}'
        )
        forbidden_admin_list = client.get(
            f'/api/admin/informes?usuario_id={self.medic_user_id}'
        )
        self.assertEqual(admin_list.status_code, 200, admin_list.get_json())
        self.assertEqual(admin_list.get_json()['cantidad'], 1)
        self.assertEqual(forbidden_admin_list.status_code, 403)

    def test_admin_edit_invalidates_approval_and_delete_reopens_study(self):
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI-1', self.order_id)),
                    'administracion.dcm',
                ),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']
        radiografia_id = registered.get_json()['radiografias'][0]['radiografia_id']
        created = client.post('/api/informes', json={
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Versión inicial.',
        })
        self.assertEqual(created.status_code, 201, created.get_json())
        report_id = created.get_json()['informe_id']
        approved = client.patch(
            f'/api/informes/{report_id}/revision',
            json={
                'usuario_id': self.medic_user_id,
                'decision': 'aprobar',
            },
        )
        self.assertEqual(approved.status_code, 200, approved.get_json())

        forbidden_edit = client.patch(
            f'/api/admin/informes/{report_id}',
            json={
                'usuario_id': self.specialist_user_id,
                'conclusion': 'Intento sin permisos.',
            },
        )
        self.assertEqual(forbidden_edit.status_code, 403, forbidden_edit.get_json())

        updated_finding = {
            'id': 'admin-mark-1',
            'tipo': 'anotacion',
            'radiografia_id': radiografia_id,
            'texto': 'Corrección administrativa trazable',
        }
        edited = client.patch(
            f'/api/admin/informes/{report_id}',
            json={
                'usuario_id': self.admin_user_id,
                'conclusion': 'Versión corregida por administración.',
                'hallazgos': [updated_finding],
            },
        )
        edited_body = edited.get_json()
        self.assertEqual(edited.status_code, 200, edited_body)
        self.assertEqual(edited_body['informe']['estado_revision'], 'Pendiente')
        self.assertEqual(edited_body['informe']['version'], 2)
        self.assertIsNone(edited_body['informe']['medico_revisor_id'])
        self.assertIsNone(edited_body['informe']['fecha_revision'])
        self.assertEqual(edited_body['informe']['hallazgos'], [updated_finding])
        self.assertEqual(
            edited_body['destinatario_medico']['usuario_id'],
            self.medic_user_id,
        )

        requesting_doctor = client.get(
            f'/api/medicos/{self.medic_user_id}/informes?estado=pendiente'
        )
        foreign_doctor = client.get(
            f'/api/medicos/{self.other_medic_user_id}/informes?estado=todos'
        )
        self.assertEqual(requesting_doctor.get_json()['cantidad'], 1)
        self.assertEqual(foreign_doctor.get_json()['cantidad'], 0)

        admin_word = client.get(
            f'/api/informes/{report_id}/word?usuario_id={self.admin_user_id}'
        )
        self.assertEqual(admin_word.status_code, 200, admin_word.get_json())
        self.assertTrue(admin_word.get_data().startswith(b'PK'))

        forbidden_delete = client.delete(
            f'/api/admin/informes/{report_id}'
            f'?usuario_id={self.other_medic_user_id}'
        )
        self.assertEqual(forbidden_delete.status_code, 403)
        deleted = client.delete(
            f'/api/admin/informes/{report_id}?usuario_id={self.admin_user_id}'
        )
        self.assertEqual(deleted.status_code, 200, deleted.get_json())
        with self.app.app_context():
            self.assertIsNone(db.session.get(Informe, report_id))
            study = db.session.get(Estudio, study_id)
            self.assertEqual(study.estado, 'Realizado')
            self.assertIsNone(study.especialista_id)

        reopened = client.get(
            '/api/estudios/pendientes-informe?estado=todos'
            f'&usuario_id={self.other_specialist_user_id}'
        )
        self.assertEqual(reopened.status_code, 200, reopened.get_json())
        self.assertEqual(reopened.get_json()['cantidad'], 1)

    def test_report_persists_structured_findings_and_measurements_alias(self):
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI-1', self.order_id)),
                    'medicion.dcm',
                ),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']
        radiografia_id = registered.get_json()['radiografias'][0]['radiografia_id']
        mediciones = [{
            'id': 'length-1',
            'tipo': 'longitud',
            'radiografia_id': radiografia_id,
            'valor': 12.4,
            'unidad': 'mm',
            'puntos': [{'x': 10.25, 'y': 20}, {'x': 30, 'y': 40.5}],
            'texto': 'Opacidad medida',
        }]
        conclusion_extensa = 'Hallazgos: ' + ('a' * 2_500)

        created = client.post('/api/informes', json={
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': conclusion_extensa,
            'mediciones': mediciones,
        })
        body = created.get_json()
        self.assertEqual(created.status_code, 201, body)
        self.assertEqual(body['hallazgos'], mediciones)
        self.assertEqual(body['mediciones'], mediciones)
        self.assertEqual(body['informe']['hallazgos'], mediciones)
        self.assertEqual(body['informe']['conclusion'], conclusion_extensa)

        detail = client.get(
            f'/api/estudios/{study_id}?usuario_id={self.specialist_user_id}'
        )
        report = detail.get_json()['estudio']['informe']
        self.assertEqual(detail.status_code, 200, detail.get_json())
        self.assertEqual(report['hallazgos'], mediciones)
        self.assertEqual(report['mediciones'], mediciones)
        with self.app.app_context():
            self.assertEqual(Informe.query.one().hallazgos, mediciones)

    def test_report_rejects_unsafe_or_excessive_findings(self):
        client = self.app.test_client()
        registered = client.post(
            '/api/dicom/register',
            data={
                'file': (
                    io.BytesIO(dicom_bytes('CI-1', self.order_id)),
                    'validacion.dcm',
                ),
                'orden_id': str(self.order_id),
                'tecnico_id': str(self.tech_id),
            },
            content_type='multipart/form-data',
        )
        self.assertEqual(registered.status_code, 201, registered.get_json())
        study_id = registered.get_json()['estudio_id']

        nested = 'fin'
        for _ in range(12):
            nested = {'nivel': nested}
        base = {
            'estudio_id': study_id,
            'usuario_id': self.specialist_user_id,
            'conclusion': 'Informe de prueba.',
        }
        overlong_conclusion = client.post('/api/informes', json={
            **base,
            'conclusion': 'x' * 10_001,
            'hallazgos': [{'tipo': 'texto'}],
        })
        self.assertEqual(
            overlong_conclusion.status_code,
            400,
            overlong_conclusion.get_json(),
        )
        self.assertIn('10000', overlong_conclusion.get_json()['message'])
        with self.app.app_context():
            self.assertEqual(Informe.query.count(), 0)

        invalid_payloads = [
            {'hallazgos': {'tipo': 'longitud'}},
            {'hallazgos': ['no-es-un-objeto']},
            {'hallazgos': [{'tipo': 'longitud', 'radiografia_id': 999999}]},
            {'hallazgos': [{'tipo': 'longitud', 'valor': float('inf')}]},
            {'hallazgos': [{'tipo': 'texto', '__proto__': {'admin': True}}]},
            {'hallazgos': [{'tipo': 'texto', 'datos': nested}]},
            {'hallazgos': [{'tipo': 'texto'} for _ in range(201)]},
            {
                'hallazgos': [
                    {'tipo': 'texto', 'texto': 'x' * 10_000}
                    for _ in range(27)
                ],
            },
            {
                'hallazgos': [{'tipo': 'texto'}],
                'mediciones': [{'tipo': 'longitud'}],
            },
        ]
        for invalid in invalid_payloads:
            with self.subTest(keys=list(invalid)):
                payload = {**base, **invalid}
                # data/json.dumps conserva Infinity para comprobar que el
                # servidor rechaza numeros no finitos aun si el parser los lee.
                response = client.post(
                    '/api/informes',
                    data=json.dumps(payload),
                    content_type='application/json',
                )
                self.assertEqual(response.status_code, 400, response.get_json())
                self.assertEqual(response.get_json()['field'], 'hallazgos')
                with self.app.app_context():
                    self.assertEqual(Informe.query.count(), 0)
                    self.assertEqual(
                        db.session.get(Estudio, study_id).estado,
                        'Realizado',
                    )

    def test_schema_upgrade_adds_nullable_findings_column_idempotently(self):
        with self.app.app_context():
            db.session.execute(text('DROP TABLE informe'))
            db.session.execute(text('''
                CREATE TABLE informe (
                    informe_id INTEGER PRIMARY KEY,
                    estudio_id INTEGER NOT NULL,
                    especialista_id INTEGER NOT NULL,
                    conclusion VARCHAR(2000)
                )
            '''))
            db.session.execute(text('''
                INSERT INTO informe (
                    informe_id, estudio_id, especialista_id, conclusion
                ) VALUES (1, 999, 999, 'Informe historico')
            '''))
            db.session.commit()

            ensure_database_schema()
            ensure_database_schema()

            columns = {
                column['name']: column
                for column in inspect(db.engine).get_columns('informe')
            }
            self.assertIn('hallazgos', columns)
            self.assertTrue(columns['hallazgos']['nullable'])
            for review_column in (
                'estado_revision',
                'medico_revisor_id',
                'observaciones_medico',
                'fecha_emision',
                'fecha_revision',
                'version',
                'actualizado_en',
            ):
                self.assertIn(review_column, columns)
            legacy_value = db.session.execute(
                text('''
                    SELECT hallazgos, estado_revision, version,
                           fecha_emision, actualizado_en
                    FROM informe WHERE informe_id = 1
                ''')
            ).one()
            self.assertIsNone(legacy_value.hallazgos)
            self.assertEqual(legacy_value.estado_revision, 'Pendiente')
            self.assertEqual(legacy_value.version, 1)
            self.assertIsNotNone(legacy_value.fecha_emision)
            self.assertIsNotNone(legacy_value.actualizado_en)

    def test_login_exposes_both_user_id_names_and_legacy_study_accepts_usuario_id(self):
        client = self.app.test_client()
        login = client.post('/api/login', json={'username': 'tec', 'password': 'x'})
        self.assertEqual(login.status_code, 200, login.get_json())
        user = login.get_json()['user']
        self.assertEqual(user['id'], self.tech_user_id)
        self.assertEqual(user['usuario_id'], self.tech_user_id)

        created = client.post('/api/estudios', json={
            'orden_id': self.order_id,
            'usuario_id': self.tech_user_id,
            'formato': 'DICOM',
        })
        self.assertEqual(created.status_code, 201, created.get_json())


if __name__ == '__main__':
    unittest.main()
