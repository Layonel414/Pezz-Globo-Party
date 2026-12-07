# Pez Globo Party

Juego multijugador en línea en español. Alguien crea una sala, comparte el código de 4 letras (o el enlace) y cada quien entra desde su celular o su compu. Sale una categoría; quien tiene el pez globo escribe una respuesta válida y el pez pasa al siguiente. La mecha es secreta: si el pez te explota, pierdes una vida. Las respuestas raras dan más puntos y llenan un medidor que regala vidas. Gana quien siga flotando.

Juego de fans inspirado en Puffer Party de Krillion.

## Qué incluye

- Salas con código y enlace para invitar (hasta 12 jugadores).
- El anfitrión elige vidas (1 a 5), duración de la mecha y si se vota por respuestas que no están en la lista.
- Mientras alguien tiene el pez, los demás ven en vivo lo que escribe.
- Si alguien pierde la conexión, el pez pasa al siguiente. Si vuelve en menos de 30 segundos conserva su lugar; si no, queda fuera de esa partida.
- Si alguien entra a mitad de partida, mira y juega en la siguiente.
- 43 categorías y 2,732 respuestas con 6 niveles de rareza.
- El servidor controla la mecha, las vidas y los puntos, así que nadie puede hacer trampa desde su navegador.

## Probarlo en tu compu

Necesitas [Node.js](https://nodejs.org) versión 18 o más nueva.

```bash
npm install
npm start
```

Abre http://localhost:3000. Para jugar con otros celulares en la misma red wifi, abre en ellos `http://IP-DE-TU-COMPU:3000` (la IP la ves con `ipconfig` en Windows o `ifconfig` en Mac/Linux).

Para correr la prueba automática (3 jugadores simulados juegan una partida completa):

```bash
npm test
```

## Publicarlo gratis en internet (GitHub + Render)

1. **Sube el proyecto a GitHub.** Crea una cuenta en github.com, luego un repositorio nuevo (por ejemplo `pez-globo-party`). En el repositorio usa *Add file → Upload files* y arrastra **todo el contenido de esta carpeta excepto `node_modules`**. Guarda con *Commit changes*.
2. **Crea una cuenta en render.com** (puedes entrar con tu cuenta de GitHub).
3. En Render toca **New → Web Service** y elige tu repositorio. Si te pide datos, usa:
   - Runtime: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance Type: **Free**
4. Toca **Deploy**. En un par de minutos te da una dirección tipo `https://pez-globo-party.onrender.com`. Esa es tu página: compártela.

Cada vez que cambies algo en GitHub, Render vuelve a publicar solo.

**Ojo con el plan gratis:** si nadie entra durante 15 minutos, el servidor se duerme y la primera visita tarda alrededor de un minuto en despertarlo. También se pierden las salas abiertas cuando se reinicia. Para una clase o una reunión, abre la página unos minutos antes.

## Cómo está hecho

```
server.js            servidor web + conexión en tiempo real (Express y Socket.IO)
game.js              reglas del juego, salas y validación de respuestas
public/              la página: index.html, estilo.css, app.js, icono.svg
data/categorias.json respuestas y rareza que usa el juego
data/categorias_fuente.py   listas editables de respuestas
data/generar_rareza.py      recalcula la rareza y genera categorias.json
pruebas/simulacion.js       partida automática con bots
```

### Agregar o cambiar categorías

1. Edita `data/categorias_fuente.py`. Cada categoría es una lista separada por comas, con las respuestas más obvias primero. Los sinónimos van con `|` (por ejemplo `Plátano|Banana`).
2. Instala la librería de frecuencia de palabras y regenera:
   ```bash
   pip install wordfreq
   python3 data/generar_rareza.py
   ```
3. Sube los cambios a GitHub.

La rareza se calcula mezclando el orden que tú le das (más obvias primero) con qué tan común es cada palabra en español según `wordfreq`. Las 4 primeras de cada lista siempre quedan como Plancton.

### Ajustes del juego

En `game.js` puedes cambiar los tiempos de la mecha (`FUSE`), los puntos para ganar una vida (`METER`), los puntos de una respuesta aceptada por votación (`VOTE_PTS`) y el máximo de jugadores (`MAX_PLAYERS`).
