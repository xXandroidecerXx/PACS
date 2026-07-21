import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { InformeAdminItem, InformesAdmin } from './informes-admin';

describe('InformesAdmin', () => {
  let component: InformesAdmin;
  let fixture: ComponentFixture<InformesAdmin>;
  let httpMock: HttpTestingController;

  const apiUrl = 'http://127.0.0.1:5000/api';
  const informe: InformeAdminItem = {
    informe_id: 81,
    estudio_id: 32,
    orden_id: 20,
    estado_revision: 'Terminado',
    conclusion: 'Patrón aéreo intestinal no obstructivo.',
    hallazgos: [{ tipo: 'longitud', texto: 'Distancia: 20 mm', nota: 'Asa intestinal' }],
    especialista: 'Ana Rojas',
    medico: 'Dr. Luis Pérez',
    medico_revisor: 'Dr. Luis Pérez',
    version: 2,
    fecha_emision: '2026-07-18T10:00:00',
    actualizado_en: '2026-07-18T11:00:00',
    estudio: {
      paciente: 'María Flores',
      historia: 7002,
      ci: '8301921',
      tipo_estudio: 'Radiografía abdominal',
      diagnostico: 'Dolor abdominal',
      fecha_estudio: '2026-07-18'
    }
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [InformesAdmin],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    fixture?.destroy();
    httpMock.verify();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function crearConSesion(): void {
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 9, rol: 'Administrador' }));
    fixture = TestBed.createComponent(InformesAdmin);
    component = fixture.componentInstance;
    fixture.detectChanges();
  }

  function responderCarga(informes: InformeAdminItem[] = [informe]): void {
    httpMock
      .expectOne(`${apiUrl}/admin/informes?usuario_id=9`)
      .flush({ success: true, informes });
    fixture.detectChanges();
  }

  it('carga todos los informes usando la sesión administrativa', () => {
    crearConSesion();
    responderCarga();

    expect(component.informes).toHaveLength(1);
    expect(component.totalTerminados).toBe(1);
    expect(component.getPaciente(component.informes[0])).toBe('María Flores');
  });

  it('no consulta el backend cuando la sesión no contiene un usuario válido', () => {
    fixture = TestBed.createComponent(InformesAdmin);
    component = fixture.componentInstance;
    fixture.detectChanges();

    expect(component.isLoading).toBe(false);
    expect(component.loadError).toContain('iniciar sesión');
    httpMock.expectNone((request) => request.url.includes('/admin/informes'));
  });

  it('filtra por estado y busca por paciente o especialista', () => {
    const pendiente = {
      ...informe,
      informe_id: 82,
      estado_revision: 'Pendiente',
      paciente: 'Carlos Lima',
      especialista: 'Sofía Méndez'
    };
    crearConSesion();
    responderCarga([informe, pendiente]);

    component.filtroEstado = 'Pendiente';
    expect(component.informesFiltrados.map((item) => item.informe_id)).toEqual([82]);

    component.filtroEstado = 'Todos';
    component.filtroTexto = 'sofia';
    expect(component.informesFiltrados.map((item) => item.informe_id)).toEqual([82]);
  });

  it('trata el estado histórico Aprobado como Terminado', () => {
    crearConSesion();
    responderCarga([{ ...informe, estado_revision: 'Aprobado' }]);

    component.filtroEstado = 'Terminado';

    expect(component.getEstado(component.informes[0])).toBe('Terminado');
    expect(component.getEstadoClass(component.informes[0])).toBe('terminado');
    expect(component.totalTerminados).toBe(1);
    expect(component.informesFiltrados.map((item) => item.informe_id)).toEqual([81]);
  });

  it('edita conclusión y notas y deja el informe pendiente de nueva finalización', () => {
    crearConSesion();
    responderCarga();

    component.abrirEdicion(informe);
    component.conclusionDraft = 'Conclusión corregida por administración.';
    component.hallazgosDraft[0].nota = 'Descripción clínica corregida.';
    component.guardarEdicion();

    const update = httpMock.expectOne(`${apiUrl}/admin/informes/81`);
    expect(update.request.method).toBe('PUT');
    expect(update.request.body).toEqual({
      usuario_id: 9,
      conclusion: 'Conclusión corregida por administración.',
      hallazgos: [
        {
          tipo: 'longitud',
          texto: 'Distancia: 20 mm',
          nota: 'Descripción clínica corregida.'
        }
      ]
    });
    update.flush({
      message: 'Informe actualizado',
      informe: { informe_id: 81, estado_revision: 'Pendiente', version: 3 }
    });

    responderCarga([
      {
        ...informe,
        estado_revision: 'Pendiente',
        version: 3,
        conclusion: 'Conclusión corregida por administración.'
      }
    ]);
    expect(component.informeEnEdicion).toBeNull();
    expect(component.getEstado(component.informes[0])).toBe('Pendiente');
  });

  it('requiere escribir ELIMINAR y usa el endpoint administrativo', () => {
    crearConSesion();
    responderCarga();

    component.abrirEliminacion(informe);
    component.eliminarInforme();
    httpMock.expectNone(`${apiUrl}/admin/informes/81?usuario_id=9`);

    component.deleteConfirmationText = 'eliminar';
    component.eliminarInforme();
    const request = httpMock.expectOne(`${apiUrl}/admin/informes/81?usuario_id=9`);
    expect(request.request.method).toBe('DELETE');
    request.flush({ message: 'Informe eliminado' });

    responderCarga([]);
    expect(component.informes).toEqual([]);
    expect(component.informeAEliminar).toBeNull();
  });

  it('descarga el Word con autorización del administrador', () => {
    crearConSesion();
    responderCarga();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:admin-word')
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn()
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    component.descargarWord(informe);
    const request = httpMock.expectOne(`${apiUrl}/informes/81/word?usuario_id=9`);
    expect(request.request.responseType).toBe('blob');
    request.flush(new Blob(['word']));

    expect(clickSpy).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:admin-word');
    expect(component.downloadingInformeId).toBeNull();
  });

  it('refresca cada diez segundos y cancela el intervalo al salir', () => {
    vi.useFakeTimers();
    crearConSesion();
    responderCarga();

    vi.advanceTimersByTime(10_000);
    responderCarga();
    fixture.destroy();
    vi.advanceTimersByTime(20_000);

    httpMock.expectNone(`${apiUrl}/admin/informes?usuario_id=9`);
  });
});
