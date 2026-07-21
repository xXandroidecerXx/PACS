import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Observable, of, throwError } from 'rxjs';

import { OrdenesTecnico } from './ordenes-tecnico';

const orderDetail = {
  success: true,
  orden: { orden_id: 7, fecha: '2026-07-17', tipo_estudio: 'Tórax' },
  paciente: { historia: 123, ci: '456', nombre: 'Ana Pérez', edad: 30, sexo: 'F' },
  medico: { nombre: 'Dra. Prueba' }
};

type PostHandler = (url: string, body: FormData) => Observable<unknown>;

function createComponent(postHandler?: PostHandler) {
  const http = {
    get: vi.fn(() => of(orderDetail)),
    post: vi.fn((url: string, body: FormData) =>
      postHandler ? postHandler(url, body) : of({ success: true })
    )
  };
  const cdr = { detectChanges: vi.fn() };
  const component = new OrdenesTecnico(http as never, cdr as never);
  return { component, http };
}

function responseFor(
  orderId = 7,
  patientId = '456',
  patientName = 'PEREZ^ANA',
  accessionNumber = 'ORD-7',
  extraMetadata: Record<string, unknown> = {},
  matchOverrides: Record<string, unknown> = {}
) {
  return {
    success: true,
    metadata: {
      patient_name: patientName,
      patient_id: patientId,
      accession_number: accessionNumber,
      modality: 'DX',
      institutional_department_name: 'Imagenología',
      ...extraMetadata
    },
    match: {
      level: 'exact',
      recommended_order_id: orderId,
      auto_select_allowed: true,
      requires_confirmation: false,
      blocking: false,
      reasons: ['PatientID coincide con el CI'],
      ...matchOverrides
    },
    candidates: [
      {
        orden_id: orderId,
        patient: { nombre_completo: patientName.replace('^', ' ') }
      }
    ]
  };
}

function selectFiles(component: OrdenesTecnico, files: File[]): void {
  const input = { files, value: 'C:\\fakepath\\study.dcm' };
  component.onFileSelected({ target: input } as unknown as Event);
}

describe('OrdenesTecnico', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('filtra historia y CI de forma exacta y nombre de forma parcial', () => {
    const { component } = createComponent();
    component.ordenesPendientes = [
      { orden_id: 1, historia: 123, ci: '456', paciente: 'Ana Pérez' },
      { orden_id: 2, historia: 1234, ci: '4567', paciente: 'Pedro López' }
    ];

    component.busquedaHistoria = '123';
    expect(component.ordenesFiltradas.map((order) => order.orden_id)).toEqual([1]);

    component.busquedaHistoria = '';
    component.busquedaCi = '456';
    expect(component.ordenesFiltradas.map((order) => order.orden_id)).toEqual([1]);

    component.busquedaCi = '';
    component.busquedaNombre = 'perez';
    expect(component.ordenesFiltradas.map((order) => order.orden_id)).toEqual([1]);
  });

  it('no convierte una recomendacion nula o vacia en la orden cero', () => {
    const { component, http } = createComponent();

    expect(component.getCandidatoOrdenId({ recommended_order_id: null })).toBeNull();
    expect(component.getCandidatoOrdenId({ recommended_order_id: '   ' })).toBeNull();
    expect(component.getCandidatoOrdenId({ recommended_order_id: 0 })).toBeNull();
    expect(component.getCandidatoOrdenId({ recommended_order_id: 7 })).toBe(7);

    component.seleccionarCandidato({ recommended_order_id: null });
    expect(http.get).not.toHaveBeenCalled();
  });

  it('analiza varios DICOM en paralelo y consolida una coincidencia segura', () => {
    const { component, http } = createComponent((_url, body) => {
      const file = body.get('file') as File;
      return of(
        responseFor(
          7,
          file.name.startsWith('ap') ? '4-56' : '456',
          'PEREZ^ANA',
          'ORD-7',
          { view_position: file.name.startsWith('ap') ? 'AP' : 'LAT' }
        )
      );
    });
    const files = [
      new File([new Uint8Array([1])], 'ap.dcm'),
      new File([new Uint8Array([2])], 'lat.dcm')
    ];

    selectFiles(component, files);

    expect(component.selectedFiles).toEqual(files);
    expect(component.archivosDicom.map((item) => item.status)).toEqual(['success', 'success']);
    expect(component.archivosDicom.every((item) => item.metadataEntries.length > 0)).toBe(true);
    expect(component.coincidenciaSegura).toBe(true);
    expect(component.analisisBloqueado).toBe(false);
    expect(component.ordenData?.orden?.orden_id).toBe(7);
    expect(component.modalidad).toBe('DX');
    expect(component.proyeccion).toBe('AP / LAT');
    expect(component.servicio).toBe('Imagenología');
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(http.get).toHaveBeenCalledOnce();
  });

  it('bloquea el lote cuando los archivos apuntan a pacientes u órdenes diferentes', () => {
    const { component, http } = createComponent((_url, body) => {
      const file = body.get('file') as File;
      return file.name === 'ana.dcm'
        ? of(responseFor(7, '456', 'PEREZ^ANA', 'ORD-7'))
        : of(responseFor(8, '999', 'LOPEZ^PEDRO', 'ORD-8'));
    });

    selectFiles(component, [
      new File([new Uint8Array([1])], 'ana.dcm'),
      new File([new Uint8Array([2])], 'pedro.dcm')
    ]);

    expect(component.analisisBloqueado).toBe(true);
    expect(component.coincidenciaSegura).toBe(false);
    expect(component.requiereConfirmacion).toBe(false);
    expect(component.puedeGuardar).toBe(false);
    expect(component.advertencias.join(' ')).toContain('órdenes diferentes');
    expect(component.advertencias.join(' ')).toContain('Patient ID distintos');
    expect(http.get).not.toHaveBeenCalled();
  });

  it('permite consultar candidatos aunque el DICOM duplicado no pueda registrarse', () => {
    const reason =
      'El archivo reutiliza un SOPInstanceUID ya registrado, pero contiene metadatos o contenido distintos. No reasigne una imagen DICOM a otro paciente; exporte una radiografía nueva con UID nuevos';
    const response = {
      ...responseFor(7, '456', 'PEREZ^ANA', 'ORD-7', {}, {
        level: 'conflict',
        auto_select_allowed: false,
        requires_confirmation: false,
        blocking: true,
        reasons: ['Hay más de una orden con el mismo nivel de coincidencia']
      }),
      identification_match: {
        level: 'ambiguous',
        recommended_order_id: null,
        auto_select_allowed: false,
        requires_confirmation: true,
        blocking: false,
        reasons: ['Hay más de una orden con el mismo nivel de coincidencia']
      },
      candidates: [
        { orden_id: 7, patient: { nombre_completo: 'Ana Pérez' } },
        { orden_id: 8, patient: { nombre_completo: 'Ana Pérez' } }
      ],
      duplicate: {
        reason,
        radiografia_id: 12,
        estudio_id: 4,
        conflict_kind: 'reused_sop_instance_uid',
        same_content: false
      }
    };
    const { component, http } = createComponent(() => of(response));

    selectFiles(component, [new File([new Uint8Array([1])], 'radiografia.dcm')]);

    expect(component.analisisBloqueado).toBe(true);
    expect(component.bloqueoSoloPorDuplicado).toBe(true);
    expect(component.identificacionSegura).toBe(false);
    expect(component.archivosDicom[0].warnings[0]).toBe(reason);
    expect(component.notification?.type).toBe('warning');
    expect(component.notification?.message).toContain('2 órdenes candidatas');
    expect(http.get).not.toHaveBeenCalled();

    component.seleccionarCandidato(component.candidatos[0]);

    expect(http.get).toHaveBeenCalledOnce();
    expect(component.ordenData?.orden?.orden_id).toBe(7);
    expect(component.puedeGuardar).toBe(false);
  });

  it('permite quitar el archivo conflictivo sin volver a analizar el resto', () => {
    const { component, http } = createComponent((_url, body) => {
      const file = body.get('file') as File;
      return file.name === 'correcto.dcm'
        ? of(responseFor(7, '456', 'PEREZ^ANA', 'ORD-7'))
        : of(responseFor(8, '999', 'LOPEZ^PEDRO', 'ORD-8'));
    });
    selectFiles(component, [
      new File([new Uint8Array([1])], 'correcto.dcm'),
      new File([new Uint8Array([2])], 'otro-paciente.dcm')
    ]);
    expect(component.analisisBloqueado).toBe(true);

    component.quitarArchivo(1);

    expect(component.selectedFiles.map((file) => file.name)).toEqual(['correcto.dcm']);
    expect(component.analisisBloqueado).toBe(false);
    expect(component.coincidenciaSegura).toBe(true);
    expect(component.ordenData?.orden?.orden_id).toBe(7);
    expect(http.post).toHaveBeenCalledTimes(2);
  });

  it('mantiene la revisión manual para un lote sin coincidencia automática', () => {
    const ambiguous = responseFor(7, '456', 'PEREZ^ANA', 'ORD-7', {}, {
      level: 'ambiguous',
      auto_select_allowed: false,
      requires_confirmation: true
    });
    const { component } = createComponent(() => of(ambiguous));
    component.busquedaNombre = 'Ana';
    component.seleccionarOrden(7);

    selectFiles(component, [
      new File([new Uint8Array([1])], 'uno.dcm'),
      new File([new Uint8Array([2])], 'dos.dcm')
    ]);

    expect(component.busquedaNombre).toBe('Ana');
    expect(component.requiereConfirmacion).toBe(true);
    expect(component.puedeGuardar).toBe(false);
    component.confirmMismatch = true;
    expect(component.puedeGuardar).toBe(true);
  });

  it('envía un único FormData con una entrada files por cada DICOM', () => {
    let registerBody: FormData | null = null;
    const { component } = createComponent((url, body) => {
      if (url.endsWith('/dicom/register')) {
        registerBody = body;
        return of({ success: true, message: 'Lote registrado' });
      }
      return of(responseFor());
    });
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 10, tecnico_id: 4 }));
    const files = [
      new File([new Uint8Array([1])], 'uno.dcm'),
      new File([new Uint8Array([2])], 'dos.dcm')
    ];
    selectFiles(component, files);
    expect(component.textoBotonRegistro).toContain('2 DICOM');

    component.guardarEstudio();

    expect(registerBody).not.toBeNull();
    const uploaded = registerBody!.getAll('files') as File[];
    expect(uploaded.map((file) => file.name)).toEqual(['uno.dcm', 'dos.dcm']);
    expect(registerBody!.has('file')).toBe(false);
    expect(registerBody!.get('orden_id')).toBe('7');
  });

  it.each([
    [409, 'entró en conflicto'],
    [422, 'no son DICOM válidos'],
    [413, 'supera el tamaño permitido']
  ])('muestra un mensaje claro cuando register responde %s', (status, expectedMessage) => {
    const { component } = createComponent((url) => {
      if (url.endsWith('/dicom/register')) {
        return throwError(() => ({ status, error: { message: 'Detalle del servidor.' } }));
      }
      return of(responseFor());
    });
    localStorage.setItem('usuario', JSON.stringify({ usuario_id: 10 }));
    selectFiles(component, [new File([new Uint8Array([1])], 'study.dcm')]);

    component.guardarEstudio();

    expect(component.notification?.type).toBe('error');
    expect(component.notification?.message).toContain(expectedMessage);
    expect(component.notification?.message).toContain('Detalle del servidor.');
  });
});
