import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';

import {
  EstudiosEspecialista,
  EstudioEspecialistaItem
} from './estudios-especialista';
import {
  HallazgoDicom,
  Visor as VisorDicom,
  VisorDicomEstudio
} from '../../../visor/visor';

@Component({
  selector: 'app-visor',
  standalone: true,
  template: ''
})
class VisorDicomStub {
  @Input({ required: true }) estudio!: VisorDicomEstudio;
  @Input() editable = false;
  @Input() hallazgos: HallazgoDicom[] = [];
  @Input() mostrarAccionInforme = false;
  @Input() etiquetaAccionInforme = '';
  @Output() readonly cerrar = new EventEmitter<void>();
  @Output() readonly hallazgosChange = new EventEmitter<HallazgoDicom[]>();
  @Output() readonly accionInforme = new EventEmitter<void>();
}

function createComponent(getResponse: unknown = { success: true, estudios: [] }) {
  const http = {
    get: vi.fn(() => of(getResponse)),
    post: vi.fn(() => of({ success: true, message: 'Informe generado correctamente' })),
    put: vi.fn(() => of({ success: true, message: 'Informe corregido y reenviado' }))
  };
  const cdr = { detectChanges: vi.fn() };
  const component = new EstudiosEspecialista(http as never, cdr as never);
  return { component, http, cdr };
}

const hallazgoLongitud: HallazgoDicom = {
  tipo: 'longitud',
  texto: 'Imagen 1: longitud 12 mm',
  nota: 'Engrosamiento focal sospechoso',
  radiografia_id: 501,
  coordenadas: [[0, 0, 0], [12, 0, 0]],
  medicion: { valor: 12, unidad: 'mm' }
};

const estudios: EstudioEspecialistaItem[] = [
  {
    estudio_id: 10,
    paciente: 'Ana Pérez',
    historia_clinica: 1234,
    ci: '6789001',
    estado: 'Realizado',
    estado_ui: 'Pendiente de informe',
    tipo_estudio: 'Radiografía de tórax',
    cantidad_imagenes: 2,
    radiografias: [
      {
        radiografia_id: 501,
        url: '/wado?requestType=WADO&objectUID=1',
        nombre_archivo: 'frontal.dcm'
      },
      { radiografia_id: 502, url: '/wado?requestType=WADO&objectUID=2' }
    ]
  },
  {
    estudio_id: 11,
    paciente: 'Luis Gómez',
    historia_clinica: 5678,
    estado: 'Informado',
    estado_ui: 'Informado',
    tipo_estudio: 'Tomografía',
    radiografias: [{ url: '/wado?requestType=WADO&objectUID=3' }]
  }
];

describe('EstudiosEspecialista', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('carga todos los estados y filtra por paciente, HC, CI y estado', () => {
    const { component, http } = createComponent({ success: true, estudios });
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27 }));

    component.cargarEstudiosPendientes();

    expect(http.get).toHaveBeenCalledWith(
      'http://127.0.0.1:5000/api/estudios/pendientes-informe?estado=todos&usuario_id=27'
    );
    expect(component.estudios).toHaveLength(2);

    component.filtroTexto = '1234';
    expect(component.estudiosFiltrados.map((estudio) => estudio.estudio_id)).toEqual([10]);
    component.filtroTexto = '6789001';
    expect(component.estudiosFiltrados.map((estudio) => estudio.estudio_id)).toEqual([10]);
    component.filtroTexto = '';
    component.filtroEstado = 'Informado';
    expect(component.estudiosFiltrados.map((estudio) => estudio.estudio_id)).toEqual([11]);
  });

  it('no consulta la bandeja si no puede identificar a la especialista', () => {
    const { component, http } = createComponent();

    component.cargarEstudiosPendientes();

    expect(http.get).not.toHaveBeenCalled();
    expect(component.loadError).toContain('identificar a la especialista');
  });

  it('abre el visor compartido con los hallazgos persistidos de un informe observado', () => {
    const observado: EstudioEspecialistaItem = {
      ...estudios[0],
      informe: {
        informe_id: 81,
        conclusion: 'Informe inicial.',
        estado_revision: 'Observado',
        hallazgos: [hallazgoLongitud]
      }
    };
    const { component } = createComponent();

    component.verDicom(observado);

    expect(component.estudioVisor).toBe(observado);
    expect(component.hallazgosVisor).toEqual([hallazgoLongitud]);
    expect(component.hallazgosVisor[0]).not.toBe(hallazgoLongitud);
  });

  it('conserva texto manual y serializa los hallazgos entregados por el visor compartido', () => {
    const { component, http } = createComponent();
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27 }));
    component.seleccionarEstudio(estudios[0]);
    component.conclusionForm = 'Descripción redactada manualmente.';
    component.verDicom(estudios[0]);

    component.actualizarHallazgosDesdeVisor([hallazgoLongitud]);

    expect(component.conclusionForm).toContain('Descripción redactada manualmente.');
    expect(component.conclusionForm).toContain('Hallazgos generados desde el visor DICOM');
    expect(component.conclusionForm).toContain('Imagen 1: longitud 12 mm');
    expect(component.getCantidadHallazgosInforme()).toBe(1);

    component.guardarInforme();

    expect(http.post).toHaveBeenCalledWith(
      'http://127.0.0.1:5000/api/informes',
      expect.objectContaining({
        estudio_id: 10,
        usuario_id: 27,
        hallazgos: [
          expect.objectContaining({
            tipo: 'longitud',
            nota: 'Engrosamiento focal sospechoso',
            radiografia_id: 501,
            coordenadas: [[0, 0, 0], [12, 0, 0]],
            medicion: { valor: 12, unidad: 'mm' }
          })
        ]
      })
    );
  });

  it('precarga y reenvía por PUT un informe observado conservando sus hallazgos', () => {
    const observado: EstudioEspecialistaItem = {
      ...estudios[0],
      estado: 'Observado',
      estado_ui: 'Observado por el médico',
      informe: {
        informe_id: 81,
        conclusion: 'Informe inicial para corregir.',
        estado_revision: 'Observado',
        observaciones_medico: 'Precisar la localización anatómica.',
        version: 1,
        hallazgos: [hallazgoLongitud]
      }
    };
    const { component, http } = createComponent({ success: true, estudios: [observado] });
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27 }));

    component.cargarEstudiosPendientes();
    component.seleccionarEstudio(component.estudios[0]);

    expect(component.conclusionForm).toBe('Informe inicial para corregir.');
    expect(component.getCantidadHallazgosInforme()).toBe(1);
    component.conclusionForm = 'Informe corregido con localización precisa.';
    component.guardarInforme();

    expect(http.put).toHaveBeenCalledWith(
      'http://127.0.0.1:5000/api/informes/81',
      expect.objectContaining({
        estudio_id: 10,
        usuario_id: 27,
        conclusion: 'Informe corregido con localización precisa.',
        hallazgos: [expect.objectContaining({ tipo: 'longitud', radiografia_id: 501 })]
      })
    );
    expect(http.post).not.toHaveBeenCalled();
  });

  it('bloquea la edición mientras espera revisión y después de terminar', () => {
    const { component } = createComponent();
    const pendiente: EstudioEspecialistaItem = {
      ...estudios[0],
      informe: { informe_id: 91, estado_revision: 'Pendiente' }
    };
    const aprobado: EstudioEspecialistaItem = {
      ...estudios[1],
      informe: { informe_id: 92, estado_revision: 'Aprobado' }
    };
    const terminado: EstudioEspecialistaItem = {
      ...estudios[1],
      informe: { informe_id: 93, estado_revision: 'Terminado' }
    };

    expect(component.puedeRedactar(pendiente)).toBe(false);
    expect(component.puedeRedactar(aprobado)).toBe(false);
    expect(component.puedeRedactar(terminado)).toBe(false);
    expect(component.getAccionInformeLabel(pendiente)).toBe('En revisión médica');
    expect(component.getAccionInformeLabel(aprobado)).toBe('Informe aprobado');
    expect(component.getAccionInformeLabel(terminado)).toBe('Informe terminado');
  });

  it('ignora Escape, espacio y letras mientras el visor hijo está abierto', () => {
    const { component } = createComponent();
    component.estudioSeleccionado = estudios[0];
    component.estudioVisor = estudios[0];
    const cerrarSpy = vi.spyOn(component, 'cerrarModal');

    for (const event of [
      new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
      new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', cancelable: true }),
      new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true })
    ]) {
      const preventDefaultSpy = vi.spyOn(event, 'preventDefault');
      component.handleKeyboard(event);
      expect(preventDefaultSpy).not.toHaveBeenCalled();
    }

    expect(cerrarSpy).not.toHaveBeenCalled();
    expect(component.estudioVisor).toBe(estudios[0]);
  });

  it('no cierra el informe si el visor hijo ya consumió Escape antes de cerrarse', () => {
    const { component } = createComponent();
    component.estudioSeleccionado = estudios[0];
    component.estudioVisor = null;
    const cerrarSpy = vi.spyOn(component, 'cerrarModal');
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    event.preventDefault();

    component.handleKeyboard(event);

    expect(cerrarSpy).not.toHaveBeenCalled();
    expect(component.estudioSeleccionado).toBe(estudios[0]);
  });

  it('sincroniza cada diez segundos y limpia el intervalo al destruirse', () => {
    vi.useFakeTimers();
    const { component, http } = createComponent();
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27 }));

    component.ngOnInit();
    expect(http.get).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(http.get).toHaveBeenCalledTimes(2);

    component.ngOnDestroy();
    vi.advanceTimersByTime(20_000);
    expect(http.get).toHaveBeenCalledTimes(2);
  });

  it('descarga el Word persistido usando el usuario de la sesión', () => {
    const { component, http } = createComponent();
    const informado: EstudioEspecialistaItem = {
      ...estudios[1],
      informe: { informe_id: 92, estado_revision: 'Terminado' }
    };
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27 }));
    http.get.mockReturnValueOnce(of(new Blob(['docx'])) as never);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:informe'),
      revokeObjectURL: vi.fn()
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    component.descargarInformeWord(informado);

    expect(http.get).toHaveBeenCalledWith(
      'http://127.0.0.1:5000/api/informes/92/word?usuario_id=27',
      { responseType: 'blob' }
    );
    expect(clickSpy).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:informe');
  });
});

describe('EstudiosEspecialista + VisorDicom', () => {
  let fixture: ComponentFixture<EstudiosEspecialista>;
  let component: EstudiosEspecialista;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 27 }));
    await TestBed.configureTestingModule({
      imports: [EstudiosEspecialista],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    })
      .overrideComponent(EstudiosEspecialista, {
        remove: { imports: [VisorDicom] },
        add: { imports: [VisorDicomStub] }
      })
      .compileComponents();

    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EstudiosEspecialista);
    component = fixture.componentInstance;
    fixture.detectChanges();
    httpMock
      .expectOne(
        'http://127.0.0.1:5000/api/estudios/pendientes-informe?estado=todos&usuario_id=27'
      )
      .flush({ success: true, estudios });
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    httpMock.verify();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('enlaza estudio, permisos, hallazgos y eventos con el visor compartido', () => {
    component.seleccionarEstudio(component.estudios[0]);
    component.verDicom(component.estudios[0]);
    fixture.detectChanges();

    const visorDebug = fixture.debugElement.query(By.directive(VisorDicomStub));
    const visor = visorDebug.componentInstance as VisorDicomStub;
    expect(visor.estudio).toBe(component.estudios[0]);
    expect(visor.editable).toBe(true);
    expect(visor.mostrarAccionInforme).toBe(true);
    expect(visor.etiquetaAccionInforme).toBe('Redactar informe');

    visor.hallazgosChange.emit([hallazgoLongitud]);
    expect(component.getCantidadHallazgosInforme()).toBe(1);
    expect(component.conclusionForm).toContain(hallazgoLongitud.texto);

    visor.accionInforme.emit();
    expect(component.estudioVisor).toBeNull();
    expect(component.estudioSeleccionado?.estudio_id).toBe(10);
  });

  it('cierra únicamente el visor cuando el hijo emite cerrar', () => {
    component.verDicom(component.estudios[0]);
    fixture.detectChanges();
    const visor = fixture.debugElement.query(By.directive(VisorDicomStub))
      .componentInstance as VisorDicomStub;

    visor.cerrar.emit();

    expect(component.estudioVisor).toBeNull();
    expect(component.estudioSeleccionado).toBeNull();
  });
});
