# Hydra

App de hidratación diaria para Android. La interfaz es web (HTML, CSS y JavaScript sin dependencias) y se empaqueta como APK con Capacitor.

## Instalar en Android

Descarga la última versión: [Hydra.apk](https://github.com/YEZZ04/hydra/releases/latest/download/Hydra.apk)

1. Ábrela en el teléfono. Si Android lo pide, permite instalar apps desde ese navegador.
2. Si Play Protect avisa de una app no reconocida, elige instalar de todos modos.
3. Si ya tenías Hydra, se actualiza encima y conserva tus datos.

Todas las versiones están en [Releases](https://github.com/YEZZ04/hydra/releases).

## Cómo se actualiza

Cada cambio que se sube a `main` genera una APK nueva (flujo `.github/workflows/apk.yml`) y la publica en Releases. Para dejar de generar la APK de un cambio, hay que dejarlo fuera de `main`.

## Archivos

- `index.html`, `styles.css`, `app.js`: la app
- `fonts/`: Inter incluida, para abrir sin red
- `sw.js` y `manifest.webmanifest`: versión instalable desde el navegador (también publicada en GitHub Pages)
- `android-app/`: configuración de Android, ícono, pantalla de arranque y sonido de los avisos
- `.github/workflows/apk.yml`: construye, firma y publica la APK

## Avisos

En la app de Android los avisos los programa el sistema, así que llegan con la app cerrada, con el sonido "cristal" (`android-app/res/raw/cristal.wav`). Traen tres botones que funcionan sin abrir la app: "1 vaso" (200 ml), "2 vasos" y "Ahora no" (repite en 15 minutos). Cada aviso sugiere 1 o 2 vasos según lo que falte para la meta y los avisos que queden en el día. El código está en `android-app/java`. También hay un widget para la pantalla de inicio con el avance de hoy y un botón "+ 1 vaso". Un día cuenta para la racha desde el 80 % de la meta, y el calendario (se abre tocando la racha) muestra el porcentaje de cada día. En el navegador solo suenan con la app abierta.

## Firma de la APK

Para que Android permita actualizar encima de una versión anterior, todas las APK deben llevar la misma firma. Se guarda en dos secretos del repositorio: `HYDRA_KEYSTORE_BASE64` y `HYDRA_KEYSTORE_PASSWORD`. Sin ellos la APK se firma con una clave provisional y funciona, pero cada versión se instala como app distinta. No pierdas la clave ni la subas al repositorio.

## Límites actuales

- Los datos se guardan solo en el teléfono.
- La meta automática se basa en la regla por peso que cita [Omni Calculator](https://www.omnicalculator.com/health/water-intake) y pide el 80 % de esa cifra (unos 26 ml por kilo), con ajustes pequeños propios por edad, género y altura, y un tope de 3,5 L. La meta personalizada puede ir de 0,5 a 6 L bajo responsabilidad de quien la define.
