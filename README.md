# voz-ptbr — webapp

Página estática que roda o nosso modelo de voz **inteiramente no navegador**:
ONNX Runtime Web (WebGPU, com fallback WASM), modelo ONNX int8 (8,6 MB) e o
fonemizador `dizione-ptbr-js` — tudo servido localmente, sem CDN nem backend.
Depois da primeira visita (≈30 MB, guardados no Cache Storage do navegador),
funciona offline.

## Rodar localmente

```bash
python3 -m http.server 8765 --directory public
# abra http://127.0.0.1:8765/          (WebGPU se disponível, senão WASM)
# abra http://127.0.0.1:8765/?provider=wasm   (força CPU)
```

## Estrutura

- `public/index.html`, `public/styles.css`, `public/app.js` — interface (pt-BR).
- `public/worker.js` — carrega fonemizador + modelo e sintetiza por frase (Web Worker).
- `public/tokens.js`, `public/player.js` — tokenização e reprodução contínua (gapless).
- `public/assets/model.onnx` + `model.json` — o modelo (int8) e metadados.
- `public/assets/dizione/` — fonemizador pt-BR (dizione-ptbr-js) + dados.
- `public/assets/ort/` — ONNX Runtime Web 1.22.0 (WebGPU/WASM).
- `Dockerfile`, `nginx.conf` — imagem nginx alpine com gzip e cache.

## Medido (Chrome, Mac M4, 1.ª execução)

Frase de 3,95 s: ~198 ms com WebGPU (~20× tempo real) e ~113 ms com WASM (~35×).

## Créditos

Ver `NOTICE`. tiny-voca e tiny-voca-ptbr (Apache-2.0), dizione-ptbr-js
(Apache-2.0 + léxico CC-BY-4.0), ONNX Runtime Web (MIT).
