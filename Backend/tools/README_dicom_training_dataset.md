# Preparación segura de un conjunto DICOM para entrenamiento

`dicom_training_dataset.py` prepara estudios radiográficos para revisión experta y
exportación a COCO y YOLO. El proceso es deliberadamente reproducible: conserva los
DICOM originales sin cambios, genera PNG limpios, mantiene las ayudas visuales fuera
de los datos de entrenamiento y divide el conjunto por paciente.

> **Uso clínico:** esta herramienta organiza datos y anotaciones; no diagnostica,
> no sustituye la lectura de un radiólogo y no convierte una sospecha radiográfica en
> un diagnóstico de enfermedad de Chagas.

## Requisitos y directorios

- Python con `pydicom`, `numpy`, `Pillow` y las dependencias del proyecto.
- Un directorio de entrada de solo lectura con archivos DICOM.
- Un directorio **público/desidentificado** para imágenes, manifiestos y etiquetas.
- Un directorio **privado** diferente para el mapa reversible de identificadores y
  la clave/sal. No se debe copiar ni publicar ese directorio con el conjunto.

Ejemplo en PowerShell:

```powershell
python Backend/tools/dicom_training_dataset.py inventory `
  --input "D:\Imagenes DICOM" `
  --output-dir "D:\dataset_torax_publico" `
  --private-dir "D:\dataset_torax_privado"
```

Si no se indica `--private-dir`, la herramienta usa un directorio privado hermano
del directorio público; nunca debe quedar dentro de `--output-dir` ni de `--input`.
En `build`, use `--overwrite` únicamente después de revisar el destino mostrado por
la herramienta. Los comandos nunca deben modificar los DICOM de entrada.

`build` no fabrica etiquetas ni crea por sí solo la revisión experta: requiere
`--reviews`, `--annotations` y `--classes`. Ejecute primero `inventory` e
`init-templates`, complete la revisión, valide y recién entonces ejecute `build`.

## Flujo recomendado

### 1. Inventariar y desidentificar referencias

```powershell
python Backend/tools/dicom_training_dataset.py inventory `
  --input "D:\Imagenes DICOM" `
  --output-dir "D:\dataset_torax_publico" `
  --private-dir "D:\dataset_torax_privado"
```

El inventario recorre los DICOM, acepta por defecto modalidades `CR` y `DX`, agrupa
por paciente mediante un seudónimo estable y genera:

- `inventory.csv` y `manifest.jsonl` en el directorio público, sin nombre, ID de
  paciente, fecha de nacimiento, accession number, UID original ni ruta original;
- `id_map.csv` y el material criptográfico en el directorio privado.

La sal debe ser aleatoria, estar protegida y reutilizarse solo para continuar el mismo
proyecto. Si se pierde, no se debe intentar reconstruir el vínculo mediante datos
clínicos publicados.

La modalidad no determina la anatomía. En la auditoría inicial de la fuente indicada
se informaron **1099 objetos con `BodyPartExamined=ABDOMEN` y 1008 de tórax/pecho**.
Esas etiquetas, además, no siempre coinciden con las carpetas. Por eso, antes de crear
clases, se deben estratificar `BodyPartExamined`, descripción, proyección y revisión
visual. No se deben mezclar abdomen y tórax bajo una sola clase de “aire”.

La misma auditoría encontró 2112 DICOM, de los cuales tres CR no tienen `PixelData` y
dos son scouts/localizadores CT. También encontró 27 archivos sin `PatientID` y un
valor reutilizado en hasta 428 archivos. El pipeline debe reportar o excluir objetos
sin píxel y localizadores, y los identificadores ausentes o aparentemente genéricos
necesitan resolución privada antes de afirmar que el split es independiente por
paciente. No se encontraron cajas, máscaras ni verdad clínica de Chagas preexistentes;
las etiquetas tienen que ser creadas y confirmadas, no inferidas de carpeta o CSV.

### 2. Crear plantillas y hacer revisión experta

```powershell
python Backend/tools/dicom_training_dataset.py init-templates `
  --inventory "D:\dataset_torax_publico\inventory.csv" `
  --output-dir "D:\dataset_torax_publico"
```

El comando no sobrescribe plantillas existentes. `--overwrite` solo debe usarse
después de respaldar explícitamente las revisiones y anotaciones humanas.

Se crean `image_review.csv`, `annotations.csv` y `classes.json`. Un radiólogo o un
profesional autorizado debe revisar **cada imagen**, verificar calidad y texto
quemado en píxeles, y confirmar o rechazar cada anotación. Un círculo propuesto por
software jamás equivale a una etiqueta experta.

Campos principales de `image_review.csv`:

| Campo | Uso |
| --- | --- |
| `image_id` | Identificador desidentificado de la imagen. |
| `patient_id` | Seudónimo usado solo para impedir fuga entre particiones. |
| `review_status` | Estado experto: `unreviewed`, `reviewed_negative`, `reviewed_positive` o `excluded`. |
| `image_quality` | Evaluación de calidad técnica. |
| `pixel_phi_review_status` | Resultado de comprobar PHI quemada dentro de los píxeles. |
| `split_override` | Partición manual excepcional, aplicada a todo el paciente. |
| `clinical_chagas_status` | Verdad clínica separada del hallazgo radiográfico. |
| `clinical_source` | Fuente autorizada de esa verdad clínica. |
| `reviewer_id`, `reviewed_at` | Trazabilidad de quién revisó y cuándo. |

`pixel_phi_review_status` admite `unreviewed`, `clear`, `contains_phi` o
`redacted_and_verified`. `clinical_chagas_status` admite `not_assessed`,
`not_available`, `confirmed_clinically`, `ruled_out_clinically` o `indeterminate`;
cualquier valor distinto de `not_assessed`/`not_available` necesita una fuente
clínica auditable. Los estados expertos distintos de `unreviewed` requieren
`reviewer_id` y una fecha ISO 8601 en `reviewed_at`.

Campos geométricos de `annotations.csv`:

```text
annotation_id,image_id,class_name,shape,annotation_status,
x_center,y_center,width,height,reviewer_id,reviewed_at,notes
```

`x_center`, `y_center`, `width` y `height` son coordenadas normalizadas respecto al
PNG completo y deben ser finitas y estar dentro de `[0, 1]`. El rectángulo derivado
también debe quedar completamente dentro de la imagen; ancho y alto deben ser
mayores que cero. Las geometrías circulares/elípticas se conservan como ayuda visual,
pero COCO y YOLO reciben la caja envolvente. `annotation_status` admite `draft`,
`confirmed` o `rejected`, y `shape` debe ser `ellipse`. Solo las anotaciones
`confirmed` con `reviewer_id` y `reviewed_at` se exportan.

### 3. Validar antes de exportar

```powershell
python Backend/tools/dicom_training_dataset.py validate `
  --inventory "D:\dataset_torax_publico\inventory.csv" `
  --reviews "D:\dataset_torax_publico\image_review.csv" `
  --annotations "D:\dataset_torax_publico\annotations.csv" `
  --classes "D:\dataset_torax_publico\classes.json"
```

`validate-annotations` es un alias de `validate`. La validación debe fallar ante
coordenadas no finitas o fuera de rango, IDs desconocidos, clases no declaradas,
estados inválidos, anotaciones confirmadas sin experto/fecha y contradicciones entre
el estado de la imagen y sus anotaciones. No continúe con advertencias de PHI en
píxeles: excluya o desidentifique la imagen mediante un proceso clínicamente
aprobado y vuelva a revisarla.

### 4. Generar imágenes y exportar

```powershell
python Backend/tools/dicom_training_dataset.py build `
  --input "D:\Imagenes DICOM" `
  --output-dir "D:\dataset_torax_publico" `
  --private-dir "D:\dataset_torax_privado" `
  --reviews "D:\dataset_torax_publico\image_review.csv" `
  --annotations "D:\dataset_torax_publico\annotations.csv" `
  --classes "D:\dataset_torax_publico\classes.json" `
  --seed 42 `
  --train-ratio 0.70 --val-ratio 0.15 --test-ratio 0.15
```

`export-images` es un alias de `build`: también exige revisión, anotaciones y clases,
y produce el flujo completo, no solo PNG. `--clahe` crea una variante adicional en
`images/clahe`; no reemplaza la imagen normalizada de `images/clean`. Los
localizadores DICOM se omiten por defecto y solo se incluyen con
`--include-localizers` tras una decisión explícita.

Estructura de salida esperada:

```text
dataset_torax_publico/
├── inventory.csv
├── manifest.jsonl
├── image_review.csv
├── annotations.csv
├── classes.json
├── images/
│   ├── clean/
│   └── clahe/                 # solo con --clahe
├── overlays/                  # círculos/elipses rojos, solo control de calidad
├── annotations/
│   ├── instances_coco.json
│   └── yolo/
│       ├── data.yaml
│       └── labels/
└── splits.json
```

## Definición de clases

La taxonomía clínica resuelta y habilitada para revisión experta es:

1. `neumotorax` (ID 1): aire en el **espacio pleural**. La elipse debe localizar la
   región sospechosa confirmada por el experto, de acuerdo con la guía institucional.
   Deben revisarse como negativos difíciles los pliegues cutáneos, el borde escapular,
   artefactos, bullas, el borde pulmonar normal y otras pseudolesiones. No use esta
   clase para aire abdominal, vólvulo ni una radiolucidez pulmonar inespecífica. Una
   anotación propuesta sigue siendo provisional hasta tener `annotation_status` igual
   a `confirmed`, `reviewer_id` y `reviewed_at`.
2. `silueta_cardiaca_aumentada` (ID 2): caja/elipse alrededor de la silueta cardíaca
   cuando el experto confirma aumento o morfología anormal en una proyección y calidad
   adecuadas. Esta clase describe lo visible en la radiografía; **no significa
   “enfermedad de Chagas”** y solo corresponde a estudios donde el corazón sea
   evaluable.

Ambas clases deben figurar como `enabled: true` y `clinically_defined: true` en
`classes.json`; sus IDs no se deben renumerar una vez iniciado un experimento. Una
clase nueva con `clinically_defined: false` continúa siendo bloqueante para `build`,
aunque tenga un nombre o anotaciones: primero necesita definición y aprobación
experta. Registre la versión de la taxonomía en COCO, YOLO y los resultados del modelo.

El diagnóstico clínico de Chagas debe almacenarse por separado en
`clinical_chagas_status` y sustentarse en una fuente autorizada, por ejemplo pruebas
serológicas y evaluación clínica conforme al protocolo institucional. Una silueta
cardíaca aumentada tiene múltiples causas y una radiografía normal no descarta Chagas.
Para investigar cardiopatía chagásica se puede combinar, durante el análisis y con la
gobernanza adecuada, el estado clínico a nivel de paciente con la clase radiográfica;
no se debe convertir automáticamente uno en el otro.

## Normalización de píxeles

La conversión aplica rescale slope/intercept cuando existen, ventana DICOM válida o
un rango robusto, y produce `uint8`. `MONOCHROME2` conserva intensidades crecientes;
`MONOCHROME1` se invierte para que ambas fotometrías tengan una apariencia coherente.
Nunca se sobrescribe el DICOM. La variante CLAHE, si se usa, debe tratarse como una
representación derivada y registrarse en el experimento para evitar mezclar pipelines.

## Círculos rojos y prevención de fuga

Los círculos/elipses rojos pertenecen exclusivamente a `overlays/` para auditoría
humana. No se dibujan sobre `images/clean`, `images/clahe` ni los DICOM. Entrenar con
marcas quemadas permitiría que el modelo aprendiera el color o contorno del anotador
en vez de la anatomía, inflaría artificialmente las métricas y volvería inútil el
modelo sobre imágenes nuevas.

Compruebe antes de entrenar que:

- ningún archivo de `overlays/` aparece en las listas de imágenes de COCO/YOLO;
- los PNG limpios no contienen trazos añadidos por esta herramienta;
- las etiquetas y manifiestos no contienen rutas privadas ni PHI;
- los tres subconjuntos son disjuntos por `patient_id`, no solo por imagen.

## Particiones y evaluación

La semilla hace reproducible la asignación `train`/`val`/`test`. Todas las imágenes
del mismo seudónimo de paciente deben quedar en una sola partición, incluso si hay
varios estudios, series o proyecciones. Cualquier `split_override` se aplica al grupo
completo y debe quedar auditado. Reserve `test` antes de ajustar hiperparámetros y no
lo use para seleccionar el modelo.

Una precisión del 95 % **no está garantizada** por el marcado, el realce ni esta
herramienta. Además, “accuracy” puede ser engañosa con clases infrecuentes. Informe
por clase sensibilidad, especificidad, precisión, recall, F1, curvas PR/ROC cuando
corresponda, AP/mAP e intervalos de confianza; mida también rendimiento por equipo,
centro, proyección y subgrupos clínicos. La validación externa y prospectiva es
necesaria antes de cualquier uso clínico.

## Privacidad y gobernanza

- La auditoría de esta fuente encontró `PatientName` en 2112 archivos, `PatientID` en
  2085, fecha de nacimiento en 2083 e institución en 2109. Por tanto, la fuente debe
  tratarse como identificable; no es un conjunto listo para compartir.
- Trate DICOM, mapas privados, sal y anotaciones clínicas como datos de salud.
- Obtenga aprobación ética/institucional, base legal y controles de acceso antes de
  procesar o compartir estudios.
- Eliminar cabeceras no basta: nombres o números pueden estar quemados en píxeles.
- Revise etiquetas estándar, secuencias anidadas y elementos privados; aplique el
  perfil de desidentificación DICOM aprobado por la institución.
- No publique `id_map.csv`, claves, rutas originales, logs con nombres de archivo ni
  el directorio privado. Limite permisos, cifre en reposo y registre accesos.
- Un hash sin una sal secreta no anonimiza IDs predecibles. La seudonimización sigue
  siendo dato personal si existe un mapa reversible.
- Conserve versiones del manifiesto, clases, revisiones, semilla y código para poder
  auditar cada modelo sin conservar PHI en artefactos públicos.

Antes de mover el resultado fuera del entorno controlado, haga una revisión de
privacidad independiente tanto de metadatos como de píxeles.
