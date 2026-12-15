# Hydra

App web de hidratación diaria, instalable en el teléfono y con uso sin conexión. HTML, CSS y JavaScript sin dependencias ni compilación.

## Archivos

- `index.html`: punto de entrada
- `styles.css`: colores, vidrio y componentes
- `app.js`: pantallas, datos y avisos
- `sw.js` y `manifest.webmanifest`: instalación y uso sin conexión

## Probar y publicar

Hay que servirla por `http://localhost` o por HTTPS (por ejemplo GitHub Pages); abriendo el archivo directamente no se activa el modo sin conexión.

Al cambiar la lista de archivos guardados en `sw.js`, subir el número de `CACHE`.

## Límites actuales

- Los datos se guardan solo en el dispositivo.
- Los avisos suenan mientras la app está abierta. Con la app cerrada harían falta notificaciones push desde un servidor.
- La meta automática es una estimación de 35 ml por kilo. Altura, edad y género se guardan pero todavía no la modifican.
