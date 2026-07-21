import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Dicom } from './dicom';

describe('Dicom', () => {
  let component: Dicom;
  let fixture: ComponentFixture<Dicom>;

  afterEach(() => vi.restoreAllMocks());

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [Dicom] }).compileComponents();
    fixture = TestBed.createComponent(Dicom);
    component = fixture.componentInstance;
  });

  it('crea el contenedor sin inicializar un motor DICOM propio', () => {
    expect(component).toBeTruthy();
    expect(component.estudioLocal).toBeNull();
    expect('renderingEngineId' in component).toBe(false);
    expect('handleKeyboard' in component).toBe(false);
  });

  it('convierte varios archivos locales en la entrada reusable de VisorDicom', () => {
    const files = [
      new File([new Uint8Array([1])], 'serie-01.dcm', { type: 'application/dicom' }),
      new File([new Uint8Array([2])], 'serie-02.dcm')
    ];

    component.loadFiles(files);

    expect(component.estudioLocal?.tipo_estudio).toBe('Estudio DICOM local');
    expect(component.estudioLocal?.radiografias).toHaveLength(2);
    expect(component.estudioLocal?.radiografias?.[0].archivo).toBe(files[0]);
    expect(component.estudioLocal?.radiografias?.[1].original_filename).toBe('serie-02.dcm');
  });

  it('permite agregar archivos al estudio local sin reemplazar los anteriores', () => {
    const first = new File([new Uint8Array([1])], 'primera.dcm');
    const next = new File([new Uint8Array([2])], 'segunda.dcm');
    component.loadFiles([first]);
    const studyId = component.estudioLocal?.estudio_id;

    component.loadFiles([next], true);

    expect(component.estudioLocal?.estudio_id).toBe(studyId);
    expect(component.estudioLocal?.radiografias?.map((item) => item.original_filename)).toEqual([
      'primera.dcm',
      'segunda.dcm'
    ]);
  });

  it('rechaza una selección que no contiene archivos DICOM', () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);

    component.loadFiles([new File(['texto'], 'nota.txt', { type: 'text/plain' })]);

    expect(alert).toHaveBeenCalledOnce();
    expect(component.estudioLocal).toBeNull();
  });

  it('conserva copias de los hallazgos y limpia el estado al cerrar', () => {
    const hallazgo = {
      tipo: 'longitud' as const,
      texto: 'Imagen 1: longitud 4 mm',
      radiografia_id: null,
      coordenadas: [[1, 2, 3]],
      medicion: { valor: 4, unidad: 'mm' }
    };
    component.loadFiles([new File([new Uint8Array([1])], 'imagen.dcm')]);
    component.actualizarHallazgos([hallazgo]);

    expect(component.hallazgosLocales).toEqual([hallazgo]);
    expect(component.hallazgosLocales[0]).not.toBe(hallazgo);
    expect(component.hallazgosLocales[0].coordenadas).not.toBe(hallazgo.coordenadas);

    component.exitViewer();
    expect(component.estudioLocal).toBeNull();
    expect(component.hallazgosLocales).toEqual([]);
  });
});
