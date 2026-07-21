import '@angular/compiler';
import { ElementRef } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

const dicomFileManager = vi.hoisted(() => ({
  add: vi.fn<(file: Blob) => string>(),
  remove: vi.fn<(index: number) => void>()
}));

vi.mock('@cornerstonejs/dicom-image-loader/imageLoader', () => ({
  internal: { setOptions: vi.fn() },
  wadors: { register: vi.fn() },
  wadouri: { register: vi.fn(), fileManager: dicomFileManager }
}));

import { HallazgoDicom, Visor, VisorDicomEstudio } from './visor';

const estudio: VisorDicomEstudio = {
  estudio_id: 42,
  paciente: 'Ana Pérez',
  historia_clinica: 'HC-100',
  tipo_estudio: 'Radiografía',
  radiografias: [
    {
      radiografia_id: 7,
      wado_url: '/api/dicom/wado/7',
      url: '/url-que-no-debe-usarse',
      metadata: { modality: 'DX' }
    }
  ]
};

const hallazgo: HallazgoDicom = {
  tipo: 'longitud',
  texto: 'Imagen 1: longitud 12 mm',
  radiografia_id: 7,
  coordenadas: [[1, 2, 3]],
  medicion: { valor: 12, unidad: 'mm' }
};

function createComponent(): Visor {
  const component = new Visor({ detectChanges: vi.fn() } as never);
  component.estudio = estudio;
  return component;
}

function keyboard(
  key: string,
  target: EventTarget,
  init: KeyboardEventInit = {}
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('Visor compartido', () => {
  afterEach(() => {
    document.body.replaceChildren();
    dicomFileManager.add.mockReset();
    dicomFileManager.remove.mockReset();
    vi.restoreAllMocks();
  });

  it('expone una API de hallazgos reutilizable y prioriza wado_url sobre url', () => {
    const component = createComponent();
    const radiografia = (component as never as {
      getRadiografias(): VisorDicomEstudio['radiografias'];
    }).getRadiografias()?.[0];
    const imageId = (component as never as { buildImageId(value: unknown): string }).buildImageId(
      radiografia?.wado_url ?? radiografia?.url
    );

    expect(imageId).toContain('/api/dicom/wado/7');
    expect(imageId).not.toContain('url-que-no-debe-usarse');
    expect(component.editable).toBe(false);
    expect(component.mostrarAccionInforme).toBe(false);
    expect(component.etiquetaAccionInforme).toBe('Redactar informe');
    expect(component.permitirAgregarArchivos).toBe(false);
    expect('cinePlaying' in component).toBe(false);
    expect(component.isCinePlaying).toBe(false);
  });

  it('registra archivos locales con el loader compartido y libera solo sus índices', () => {
    const component = createComponent();
    const localFile = new File([new Uint8Array([1, 2, 3])], 'local.dcm');
    dicomFileManager.add.mockReturnValue('dicomfile:17');

    const imageId = (component as never as {
      buildViewerImageId(value: { archivo: Blob }): string;
    }).buildViewerImageId({ archivo: localFile });
    (component as never as { releaseLocalFiles(): void }).releaseLocalFiles();

    expect(imageId).toBe('dicomfile:17');
    expect(dicomFileManager.add).toHaveBeenCalledWith(localFile);
    expect(dicomFileManager.remove).toHaveBeenCalledWith(17);
  });

  it('agrega DICOM locales al stack activo sin reiniciar sus imágenes existentes', async () => {
    const component = createComponent();
    component.permitirAgregarArchivos = true;
    component.isViewerLoading = false;
    component.viewerImages = [
      { imageId: 'wadouri:https://example.test/primera.dcm', radiografia: { radiografia_id: 7 } }
    ];
    component.currentImageIndex = 0;
    const viewport = {
      setStack: vi.fn().mockResolvedValue(undefined),
      render: vi.fn()
    };
    vi.spyOn(component as never as { getStackViewport(): unknown }, 'getStackViewport')
      .mockReturnValue(viewport);
    vi.spyOn(
      component as never as { actualizarMetadataDicom(index: number): void },
      'actualizarMetadataDicom'
    ).mockImplementation(() => undefined);
    dicomFileManager.add.mockReturnValue('dicomfile:21');
    const added = vi.fn();
    component.archivosAgregados.subscribe(added);
    const localFile = new File([new Uint8Array([4, 5])], 'segunda.dcm');

    await component.agregarArchivosLocales([localFile]);

    expect(component.viewerImages.map((image) => image.imageId)).toEqual([
      'wadouri:https://example.test/primera.dcm',
      'dicomfile:21'
    ]);
    expect(viewport.setStack).toHaveBeenCalledWith(
      ['wadouri:https://example.test/primera.dcm', 'dicomfile:21'],
      0
    );
    expect(added).toHaveBeenCalledWith([localFile]);
  });

  it('solo ejecuta R, I, Espacio y flechas cuando el viewport tiene el foco', () => {
    const component = createComponent();
    const viewport = document.createElement('div');
    viewport.tabIndex = 0;
    const outside = document.createElement('button');
    document.body.append(viewport, outside);
    component.dicomViewport = new ElementRef(viewport);

    const reset = vi.spyOn(component, 'resetearVista');
    const invert = vi.spyOn(component, 'invertirImagen');
    const cine = vi.spyOn(component, 'alternarCine');
    const next = vi.spyOn(component, 'siguienteImagen').mockResolvedValue();

    outside.focus();
    component.handleKeyboard(keyboard('r', outside));
    component.handleKeyboard(keyboard('i', outside));
    component.handleKeyboard(keyboard(' ', outside, { code: 'Space' }));
    component.handleKeyboard(keyboard('ArrowRight', outside));
    expect(reset).not.toHaveBeenCalled();
    expect(invert).not.toHaveBeenCalled();
    expect(cine).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();

    viewport.focus();
    component.handleKeyboard(keyboard('r', viewport));
    component.handleKeyboard(keyboard('i', viewport));
    component.handleKeyboard(keyboard(' ', viewport, { code: 'Space' }));
    component.handleKeyboard(keyboard('ArrowRight', viewport));
    expect(reset).toHaveBeenCalledOnce();
    expect(invert).toHaveBeenCalledOnce();
    expect(cine).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  });

  it('no captura teclas desde input, textarea, select, contenteditable ni role=textbox', () => {
    const component = createComponent();
    const viewport = document.createElement('div');
    viewport.tabIndex = 0;
    document.body.appendChild(viewport);
    component.dicomViewport = new ElementRef(viewport);
    const cine = vi.spyOn(component, 'alternarCine');
    const contenteditable = document.createElement('div');
    contenteditable.contentEditable = 'true';
    contenteditable.tabIndex = 0;
    const textboxRole = document.createElement('div');
    textboxRole.setAttribute('role', 'textbox');
    textboxRole.tabIndex = 0;
    const targets = [
      document.createElement('input'),
      document.createElement('textarea'),
      document.createElement('select'),
      contenteditable,
      textboxRole
    ];

    for (const target of targets) {
      viewport.appendChild(target);
      target.focus();
      expect(viewport.contains(document.activeElement)).toBe(true);
      component.handleKeyboard(keyboard(' ', target, { code: 'Space' }));
    }
    expect(cine).not.toHaveBeenCalled();
  });

  it('mientras el diálogo está abierto deja escribir y solo atiende Escape o Ctrl/Cmd+Enter', () => {
    const component = createComponent();
    const save = vi.fn();
    const cancel = vi.fn();
    (component as never as {
      openAnnotationDialog(
        tool: string,
        text: string,
        editing: boolean,
        image: number,
        save: (text: string) => void,
        remove: undefined,
        cancel: () => void
      ): void;
    }).openAnnotationDialog('ArrowAnnotate', '', false, 0, save, undefined, cancel);
    component.annotationDraft = 'Hallazgo con espacio e i';

    const textarea = document.createElement('textarea');
    const space = keyboard(' ', textarea, { code: 'Space' });
    const letterI = keyboard('i', textarea);
    component.handleKeyboard(space);
    component.handleKeyboard(letterI);
    expect(space.defaultPrevented).toBe(false);
    expect(letterI.defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();

    component.handleKeyboard(keyboard('Enter', textarea, { ctrlKey: true }));
    expect(save).toHaveBeenCalledWith('Hallazgo con espacio e i');
    expect(component.annotationDialog).toBeNull();

    (component as never as {
      openAnnotationDialog(
        tool: string,
        text: string,
        editing: boolean,
        image: number,
        save: (text: string) => void,
        remove: undefined,
        cancel: () => void
      ): void;
    }).openAnnotationDialog('ArrowAnnotate', '', false, 0, save, undefined, cancel);
    component.handleKeyboard(keyboard('Escape', textarea));
    expect(cancel).toHaveBeenCalledOnce();
    expect(component.annotationDialog).toBeNull();
  });

  it('da foco automático al textarea de la nota clínica', async () => {
    const component = createComponent();
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    component.annotationTextarea = new ElementRef(textarea);
    (component as never as {
      openAnnotationDialog(
        tool: string,
        text: string,
        editing: boolean,
        image: number,
        save: (text: string) => void
      ): void;
    }).openAnnotationDialog('Length', '', false, 0, vi.fn());

    await Promise.resolve();
    expect(document.activeElement).toBe(textarea);
  });

  it('ignora el eco del último hallazgosChange y no convierte una marca dinámica en persistida', () => {
    const component = createComponent();
    const dynamic = {
      ...hallazgo,
      annotationUid: 'cornerstone-1',
      imageIndex: 0
    };
    component.hallazgosVisor = [dynamic];
    let echo: HallazgoDicom[] = [];
    component.hallazgosChange.subscribe((value) => (echo = value));
    (component as never as { emitirHallazgos(): void }).emitirHallazgos();

    component.hallazgos = echo;
    component.ngOnChanges({
      hallazgos: {
        previousValue: [],
        currentValue: echo,
        firstChange: false,
        isFirstChange: () => false
      }
    });

    expect(component.hallazgosVisor).toHaveLength(1);
    expect(component.hallazgosVisor[0].annotationUid).toBe('cornerstone-1');
    expect(component.hallazgosVisor[0].persisted).not.toBe(true);
  });

  it('mezcla hallazgos persistidos con nuevas marcas y conserva los persistidos al borrar dinámicas', () => {
    const component = createComponent();
    (component as never as { cargarHallazgosPersistidos(value: HallazgoDicom[]): void })
      .cargarHallazgosPersistidos([hallazgo]);
    const dynamic = {
      tipo: 'anotacion' as const,
      texto: 'Imagen 1: lesión señalada',
      nota: 'lesión señalada',
      radiografia_id: 7,
      coordenadas: [[3, 4, 5]],
      medicion: { etiqueta: 'lesión señalada' },
      annotationUid: 'cornerstone-2',
      imageIndex: 0
    };
    const merge = (component as never as {
      mergeCornerstoneHallazgos(value: typeof dynamic[]): typeof component.hallazgosVisor;
    }).mergeCornerstoneHallazgos.bind(component);

    const combined = merge([dynamic]);
    component.hallazgosVisor = combined;
    const afterDynamicRemoval = merge([]);

    expect(combined.map((item) => item.annotationUid)).toEqual([
      'cornerstone-2',
      'persisted-42-0'
    ]);
    expect(afterDynamicRemoval.map((item) => item.annotationUid)).toEqual(['persisted-42-0']);
  });

  it('mezcla hallazgos persistidos con nuevas marcas y conserva los persistidos al borrar dinámicas', () => {
    const component = createComponent();
    (component as never as { cargarHallazgosPersistidos(value: HallazgoDicom[]): void })
      .cargarHallazgosPersistidos([hallazgo]);
    const dynamic = {
      tipo: 'anotacion' as const,
      texto: 'Imagen 1: lesión señalada',
      nota: 'lesión señalada',
      radiografia_id: 7,
      coordenadas: [[3, 4, 5]],
      medicion: { etiqueta: 'lesión señalada' },
      annotationUid: 'cornerstone-2',
      imageIndex: 0
    };
    const merge = (component as never as {
      mergeCornerstoneHallazgos(value: typeof dynamic[]): typeof component.hallazgosVisor;
    }).mergeCornerstoneHallazgos.bind(component);

    const combined = merge([dynamic]);
    component.hallazgosVisor = combined;
    const afterDynamicRemoval = merge([]);

    expect(combined.map((item) => item.annotationUid)).toEqual([
      'cornerstone-2',
      'persisted-42-0'
    ]);
    expect(afterDynamicRemoval.map((item) => item.annotationUid)).toEqual(['persisted-42-0']);
  });

  it('emite copias estructuradas y las acciones públicas con el tipo esperado', () => {
    const component = createComponent();
    const changed = vi.fn();
    const close = vi.fn();
    const action = vi.fn();
    component.hallazgosChange.subscribe(changed);
    component.cerrar.subscribe(close);
    component.accionInforme.subscribe(action);

    (component as never as { cargarHallazgosPersistidos(value: HallazgoDicom[]): void })
      .cargarHallazgosPersistidos([hallazgo]);
    (component as never as { emitirHallazgos(): void }).emitirHallazgos();
    component.emitirAccionInforme();
    component.cerrarVisor();

    expect(changed).toHaveBeenCalled();
    expect(changed.mock.calls.at(-1)?.[0]).toEqual([hallazgo]);
    expect(changed.mock.calls.at(-1)?.[0]).not.toBe(component.hallazgos);
    expect(action).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledWith(undefined);
    expect(close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledWith(undefined);
  });
});
