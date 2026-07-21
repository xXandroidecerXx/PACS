import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { Citas, PacienteCita } from './citas';

describe('Citas', () => {
  let component: Citas;
  let fixture: ComponentFixture<Citas>;
  let httpMock: HttpTestingController;

  const ana: PacienteCita = {
    historia: 101,
    ci: '00123456-LP',
    nombre: 'Ana',
    apellido: 'Perez',
    fecha_nac: '1990-01-02',
    sexo: 'F'
  };

  const carlos: PacienteCita = {
    historia: 1201,
    ci: '10-20-SC',
    nombre: 'Carlos',
    apellido: 'Rojas',
    fecha_nac: '1978-08-09',
    sexo: 'M'
  };

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [Citas],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    })
    .compileComponents();

    httpMock = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(Citas);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('envia el termino libre como parametro y selecciona una coincidencia unica', () => {
    component.historialBusqueda = ' 001.23456 lp ';

    component.buscarPaciente();

    const request = httpMock.expectOne((req) =>
      req.url === 'https://api.varnetta.com/api/pacientes' &&
      req.params.get('q') === '001.23456 lp'
    );
    expect(request.request.method).toBe('GET');
    request.flush({ success: true, pacientes: [ana] });

    expect(component.pacienteEncontrado).toEqual(ana);
    expect(component.pacientesCoincidentes).toEqual([]);
    expect(component.fechaNacimientoStr).toBe('02/01/1990');
  });

  it('muestra varias coincidencias y permite seleccionar al paciente correcto', () => {
    component.historialBusqueda = 'a';

    component.buscarPaciente();
    httpMock.expectOne((req) => req.params.get('q') === 'a').flush({
      success: true,
      pacientes: [ana, carlos]
    });
    fixture.detectChanges();

    expect(component.pacienteEncontrado).toBeNull();
    expect(component.pacientesCoincidentes).toHaveLength(2);

    const opciones = fixture.nativeElement.querySelectorAll('.patient-option');
    expect(opciones).toHaveLength(2);
    opciones[1].click();
    fixture.detectChanges();

    expect(component.pacienteEncontrado).toEqual(carlos);
    expect(component.pacientesCoincidentes).toEqual([]);
  });

  it('informa cuando la busqueda no devuelve pacientes', () => {
    vi.useFakeTimers();
    component.historialBusqueda = 'persona inexistente';

    component.buscarPaciente();
    httpMock.expectOne((req) => req.params.get('q') === 'persona inexistente').flush({
      success: true,
      pacientes: []
    });

    expect(component.pacienteEncontrado).toBeNull();
    expect(component.notification?.message).toContain('no encontrado');
  });
});
