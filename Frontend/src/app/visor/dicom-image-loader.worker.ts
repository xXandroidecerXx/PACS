// Angular emite estos WASM como archivos y devuelve su URL pública.
// @ts-expect-error El codec publica el binario sin declaración TypeScript.
import charlsWasmUrl from '@cornerstonejs/codec-charls/decodewasm?url';
// @ts-expect-error El codec publica el binario sin declaración TypeScript.
import libjpegWasmUrl from '@cornerstonejs/codec-libjpeg-turbo-8bit/decodewasm?url';
// @ts-expect-error El codec publica el binario sin declaración TypeScript.
import openjpegWasmUrl from '@cornerstonejs/codec-openjpeg/decodewasm?url';
// @ts-expect-error El codec publica el binario sin declaración TypeScript.
import openjphWasmUrl from '@cornerstonejs/codec-openjph/wasm?url';

const wasmAssets = new Map<string, string>([
  ['/@cornerstonejs/codec-charls/decodewasm', charlsWasmUrl],
  ['/@cornerstonejs/codec-libjpeg-turbo-8bit/decodewasm', libjpegWasmUrl],
  ['/@cornerstonejs/codec-openjpeg/decodewasm', openjpegWasmUrl],
  ['/@cornerstonejs/codec-openjph/wasm', openjphWasmUrl]
]);

const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const requestedUrl = input instanceof Request ? input.url : input.toString();
  const replacement = [...wasmAssets].find(([suffix]) => requestedUrl.endsWith(suffix))?.[1];
  return nativeFetch(replacement ?? input, init);
}) as typeof globalThis.fetch;

// El paquete expone decodeTask mediante Comlink al evaluarse dentro del worker.
import '@cornerstonejs/dicom-image-loader';
