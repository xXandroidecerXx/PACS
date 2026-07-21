import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';

import { InformeMedicoItem, Reportes } from './reportes';
import {
  HallazgoDicom,
  Visor,
  VisorDicomEstudio
} from '../../../visor/visor';

@Component({
  selector: 'app-visor',
  standalone: true,
  template: ''
})
class VisorStub {
  @Input({ required: true }) estudio!: VisorDicomEstudio;
  @Input() editable = false;
  @Input() hallazgos: HallazgoDicom[] = [];
  @Input() mostrarAccionInforme = false;
  @Input() etiquetaAccionInforme = '';
  @Output() readonly cerrar = new EventEmitter<void>();
  @Output() readonly hallazgosChange = new EventEmitter<HallazgoDicom[]>();
  @Output() readonly accionInforme = new EventEmitter<void>();
}

describe('Reportes', () => {
  let component: Reportes;
  let fixture: ComponentFixture<Reportes>;
  let httpMock: HttpTestingController;

  const apiUrl = 'http://127.0.0.1:5000/api';
  const hallazgoInicial: HallazgoDicom = {
    tipo: 'longitud',
    texto: 'Distancia: 24,1 mm',
    radiografia_id: 91,
    coordenadas: [[10, 20], [30, 40]],
    medicion: { longitud_mm: 24.1 }
  };
  const informePendiente: InformeMedicoItem = {
    informe_id: 51,
    estudio_id: 17,
    estado_revision: 'Pendiente',
    conclusion: 'Sin signos de obstrucción intestinal.',
    hallazgos: [hallazgoInicial],
    especialista: 'Dra. Ana Rojas',
    fecha_emision: '2026-07-18T10:30:00',
    version: 1,
    estudio: {
      paciente: 'María Pérez',
      historia: 7001,
      ci: '9283746',
      tipo_estudio: 'Radiografía abdominal',
      diagnostico: 'Dolor abdominal',
      fecha_estudio: '2026-07-18'
    }
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [Reportes],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    })
      .overrideComponent(Reportes, {
        remove: { imports: [Visor] },
        add: { imports: [VisorStub] }
      })
      .compileComponents();

    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    fixture?.destroy();
    httpMock.verify();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function crearComponenteConSesion(): void {
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27, medico_id: 4 }));
    fixture = TestBed.createComponent(Reportes);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  function responderCarga(informes: InformeMedicoItem[] = [informePendiente]): void {
    httpMock.expectOne(`${apiUrl}/informes/medico/27`).flush({ success: true, informes });
    fixture.detectChanges();
  }

  it('carga la bandeja del médico usando usuario_id de la sesión', () => {
    crearComponenteConSesion();
    responderCarga();

    expect(component.informes).toHaveLength(1);
    expect(component.totalPendientes).toBe(1);
    expect(component.getPaciente(component.informes[0])).toBe('María Pérez');
    expect(component.loadError).toBe('');
  });

  it('muestra un error de sesión sin consultar el backend cuando falta el usuario', () => {
    fixture = TestBed.createComponent(Reportes);
    component = fixture.componentInstance;
    fixture.detectChanges();

    expect(component.usuarioId).toBeNull();
    expect(component.isLoading).toBe(false);
    expect(component.loadError).toContain('iniciar sesión');
    httpMock.expectNone((request) => request.url.includes('/informes/medico/'));
  });

  it('exige una observación y devuelve el informe con la decisión esperada', () => {
    crearComponenteConSesion();
    responderCarga();

    component.abrirRevision('observar', informePendiente);
    component.enviarRevision();
    httpMock.expectNone(`${apiUrl}/informes/51/revision`);

    component.observacionesDraft = 'Aclarar la correlación con el hallazgo del ROI.';
    component.enviarRevision();

    const revision = httpMock.expectOne(`${apiUrl}/informes/51/revision`);
    expect(revision.request.method).toBe('PATCH');
    expect(revision.request.body).toEqual({
      usuario_id: 27,
      decision: 'observar',
      observaciones: 'Aclarar la correlación con el hallazgo del ROI.',
      conclusion: 'Sin signos de obstrucción intestinal.',
      hallazgos: [hallazgoInicial]
    });
    revision.flush({
      message: 'Informe devuelto a la especialista',
      informe: { informe_id: 51, estado_revision: 'Observado' }
    });

    responderCarga([{ ...informePendiente, estado_revision: 'Observado' }]);
    expect(component.getEstado(component.informes[0])).toBe('Observado');
    expect(component.revisionDialog).toBeNull();
  });

  it('termina un informe pendiente sin exigir comentario', () => {
    crearComponenteConSesion();
    responderCarga();

    component.abrirRevision('terminar', informePendiente);
    component.enviarRevision();

    const revision = httpMock.expectOne(`${apiUrl}/informes/51/revision`);
    expect(revision.request.body).toEqual({
      usuario_id: 27,
      decision: 'terminar',
      observaciones: '',
      conclusion: 'Sin signos de obstrucción intestinal.',
      hallazgos: [hallazgoInicial]
    });
    revision.flush({
      message: 'Informe terminado',
      informe: { informe_id: 51, estado_revision: 'Terminado' }
    });

    responderCarga([{ ...informePendiente, estado_revision: 'Terminado' }]);
    expect(component.totalTerminados).toBe(1);
  });

  it('permite al médico solicitante guardar una conclusión editada sin terminar', () => {
    crearComponenteConSesion();
    responderCarga();
    component.abrirDetalle(informePendiente);
    component.conclusionDraft = 'Conclusión ajustada durante la revisión médica.';
    const hallazgoMedico: HallazgoDicom = {
      tipo: 'anotacion',
      texto: 'Correlacionar con el punto de dolor.',
      radiografia_id: 91,
      coordenadas: [[12, 18]],
      medicion: {}
    };
    component.actualizarHallazgosDesdeVisor([hallazgoMedico]);

    component.guardarEdicionMedica();

    const edition = httpMock.expectOne(`${apiUrl}/informes/51/edicion-medica`);
    expect(edition.request.method).toBe('PATCH');
    expect(edition.request.body).toEqual({
      usuario_id: 27,
      conclusion: 'Conclusión ajustada durante la revisión médica.',
      hallazgos: [hallazgoMedico]
    });
    edition.flush({
      message: 'Cambios médicos guardados',
      informe: {
        informe_id: 51,
        estado_revision: 'Pendiente',
        conclusion: 'Conclusión ajustada durante la revisión médica.'
      }
    });

    expect(component.informeSeleccionado?.conclusion).toBe(
      'Conclusión ajustada durante la revisión médica.'
    );
    expect(component.isSavingDraft).toBe(false);
  });

  it('expone las radiografías persistidas al visor DICOM del médico', () => {
    const informeConDicom: InformeMedicoItem = {
      ...informePendiente,
      estudio: {
        ...informePendiente.estudio,
        radiografias: [
          {
            radiografia_id: 91,
            nombre_archivo: 'abdomen-01.dcm',
            wado_url: '/api/dicom/wado?requestType=WADO&objectUID=1.2.3'
          }
        ]
      }
    };
    crearComponenteConSesion();
    responderCarga([informeConDicom]);

    expect(component.getRadiografias(informeConDicom)).toHaveLength(1);
    component.abrirVisor(informeConDicom);
    expect(component.visorInforme).toBe(informeConDicom);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();

    const visor = fixture.debugElement.query(By.directive(VisorStub))
      .componentInstance as VisorStub;
    expect(visor.estudio.estudio_id).toBe(17);
    expect(visor.estudio.radiografias).toHaveLength(1);
    expect(visor.editable).toBe(true);
    expect(visor.hallazgos).toEqual([hallazgoInicial]);
    expect(visor.hallazgos).not.toBe(informeConDicom.hallazgos);
    expect(visor.mostrarAccionInforme).toBe(true);
    expect(visor.etiquetaAccionInforme).toContain('revisión');

    const hallazgoNuevo: HallazgoDicom = {
      tipo: 'angulo',
      texto: 'Ángulo: 42°',
      nota: 'Control médico',
      radiografia_id: 91,
      coordenadas: [[1, 2], [3, 4], [5, 6]],
      medicion: { angulo_grados: 42 }
    };
    visor.hallazgosChange.emit([hallazgoNuevo]);
    expect(component.hallazgosDraft).toEqual([hallazgoNuevo]);
    expect(component.hallazgosDraft).not.toBe(visor.hallazgos);

    visor.accionInforme.emit();
    expect(component.visorInforme).toBeNull();
    expect(component.visorEstudio).toBeNull();
  });

  it('abre el visor en modo lectura si el informe ya está terminado y deja Escape al hijo', () => {
    const informeTerminado: InformeMedicoItem = {
      ...informePendiente,
      estado_revision: 'Terminado',
      estudio: {
        ...informePendiente.estudio,
        radiografias: [
          {
            radiografia_id: 91,
            nombre_archivo: 'abdomen-01.dcm',
            wado_url: '/api/dicom/wado?requestType=WADO&objectUID=1.2.3'
          }
        ]
      }
    };
    crearComponenteConSesion();
    responderCarga([informeTerminado]);

    component.abrirVisor(informeTerminado);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const visor = fixture.debugElement.query(By.directive(VisorStub))
      .componentInstance as VisorStub;

    expect(visor.editable).toBe(false);
    expect(visor.etiquetaAccionInforme).toBe('Volver al informe');
    component.onEscape();
    expect(component.visorInforme).toBe(informeTerminado);

    const escapeAtendidoPorVisor = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true
    });
    escapeAtendidoPorVisor.preventDefault();
    visor.cerrar.emit();
    component.onEscape(escapeAtendidoPorVisor);
    expect(component.visorInforme).toBeNull();
    expect(component.informeSeleccionado).not.toBeNull();
  });

  it('descarga el documento Word desde el informe seleccionado', () => {
    crearComponenteConSesion();
    responderCarga();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:informe-test')
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn()
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    component.descargarWord(informePendiente);
    const download = httpMock.expectOne(
      `${apiUrl}/informes/51/word?usuario_id=27`
    );
    expect(download.request.method).toBe('GET');
    expect(download.request.responseType).toBe('blob');
    download.flush(new Blob(['word'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));

    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:informe-test');
    expect(clickSpy).toHaveBeenCalled();
    expect(component.downloadingInformeId).toBeNull();
  });

  it('refresca en segundo plano y detiene el intervalo al destruirse', () => {
    vi.useFakeTimers();
    crearComponenteConSesion();
    responderCarga();

    vi.advanceTimersByTime(10_000);
    responderCarga();
    expect(component.ultimaActualizacion).not.toBeNull();

    fixture.destroy();
    vi.advanceTimersByTime(20_000);
    httpMock.expectNone(`${apiUrl}/informes/medico/27`);
  });
});
