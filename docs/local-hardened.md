# локальный запуск усиленной версии cobalt

ветка `custom` этого форка меняет поведение по умолчанию так, чтобы инстанс
был закрыт снаружи. ветка `main` — чистая копия оригинального cobalt, без этих правок.
подробности изменений — в разделе [что изменено](#что-изменено).

## вариант 1: docker compose

```sh
git clone -b custom https://github.com/prosto-andrew/prosto-cobalt
cd prosto-cobalt/docs/examples

# ключ api (UUIDv4)
KEY=$(node -e 'console.log(crypto.randomUUID())')  # или: uuidgen | tr A-Z a-z
cat > keys.json <<EOF
{ "$KEY": { "name": "local", "limit": "unlimited" } }
EOF
echo "ваш ключ: $KEY"

docker compose -f docker-compose.example.yml up -d --build
```

api будет доступен только с этого компьютера: `http://127.0.0.1:9000/`.

на windows docker desktop не обязателен: те же команды работают внутри wsl
с docker engine, и адрес `http://127.0.0.1:9000/` открывается из windows.
wsl выключается через несколько секунд после закрытия последнего окна, вместе
с контейнером, и загрузки обрываются. пока cobalt нужен, держите окно wsl
открытым, например с командой `wsl -- sleep infinity`.
после `docker compose down` порт 9000 в windows освобождается с задержкой
в несколько секунд.

## вариант 2: без docker (node >= 24, pnpm)

для node 24 и 26 модуль `isolated-vm` ставится готовой сборкой. более старым
версиям node он не подходит, а более новым понадобится компилятор c++.

### linux, macos

```sh
git clone -b custom https://github.com/prosto-andrew/prosto-cobalt
cd prosto-cobalt
pnpm install --frozen-lockfile

KEY=$(node -e 'console.log(crypto.randomUUID())')
echo "{ \"$KEY\": { \"name\": \"local\", \"limit\": \"unlimited\" } }" > keys.json

cd api
API_URL=http://127.0.0.1:9000/ \
API_KEY_URL=file://$PWD/../keys.json \
node src/cobalt
```

### windows (powershell)

```powershell
git clone -b custom https://github.com/prosto-andrew/prosto-cobalt
cd prosto-cobalt
pnpm install --frozen-lockfile

# ключ сохраняется рядом с папкой репозитория, а не внутри неё
node -e "const k=crypto.randomUUID();fs.writeFileSync('../keys.json',JSON.stringify({[k]:{name:'local',limit:'unlimited'}}));console.log('ваш ключ:',k)"

$env:API_URL = 'http://127.0.0.1:9000/'
$env:API_KEY_URL = ([Uri](Resolve-Path ..\keys.json).Path).AbsoluteUri
cd api
node src/cobalt
```

`API_KEY_URL` на windows — это полный адрес вида `file:///D:/папка/keys.json`
(пробелы записываются как `%20`). не создавайте `keys.json` через `>` или
`Out-File`: powershell 5 добавляет в начало файла bom, и ключи не прочитаются.

## проверка

```sh
# без ключа — отказ (error.api.auth.key.missing)
curl -s http://127.0.0.1:9000/ -X POST \
  -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -d '{"url":"https://soundcloud.com/..."}'

# с ключом
curl -s http://127.0.0.1:9000/ -X POST \
  -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -H "Authorization: Api-Key $KEY" \
  -d '{"url":"https://soundcloud.com/..."}'
```

в powershell кавычки внутри `-d` нужно экранировать:

```powershell
curl.exe -s http://127.0.0.1:9000/ -H "Accept: application/json" -H "Content-Type: application/json" -H "Authorization: Api-Key $KEY" -d '{\"url\":\"https://soundcloud.com/...\"}'
```

## веб-интерфейс (по желанию)

```sh
cd web
export WEB_DEFAULT_API=http://127.0.0.1:9000/   # нужен и для build, и для preview
pnpm run build
pnpm exec vite preview --host 127.0.0.1 --port 5173
```

в powershell вместо `export` — `$env:WEB_DEFAULT_API = 'http://127.0.0.1:9000/'`.

`vite preview` работает только по **https** с самоподписанным сертификатом
(плагин `@vitejs/plugin-basic-ssl`): откройте `https://127.0.0.1:5173/` и примите
предупреждение браузера. поэтому api запускайте с `CORS_URL=https://127.0.0.1:5173`
(именно `https`, без `/` в конце). ключ вводится в веб-интерфейсе:
настройки → instances → включить свой инстанс и указать api key.

ключ хранится в `localStorage` браузера в открытом виде и попадает в файл
экспорта настроек (настройки → advanced → export) — не делитесь этим файлом.

## вход в instagram (по желанию)

cobalt сначала пробует все способы без входа. аккаунт используется, только если
без него пост не отдаётся. создайте `cookies.json` вне репозитория:

```json
{ "instagram": ["sessionid=...; csrftoken=...; ds_user_id=...; mid=...; ig_did=..."] }
```

значения берутся в браузере, где вы вошли в instagram: F12 → application →
cookies → `https://www.instagram.com`. путь к файлу укажите в `COOKIE_PATH`
(обычный путь, не `file://`) и перезапустите api.

- `sessionid` даёт полный доступ к аккаунту: никому не передавайте этот файл.
- instagram может ограничить аккаунт за автоматические запросы, лучше
  использовать отдельный.
- любой, у кого есть ключ к вашему api, сможет скачивать то, что видит аккаунт.

## обновление из оригинального cobalt

1. на github откройте форк, переключитесь на ветку `main` и нажмите **Sync fork**.
2. влейте обновления в `custom`:

```sh
cd prosto-cobalt
git checkout custom
git pull
git fetch origin main
git merge origin/main   # при конфликтах — решить, затем git commit
git push
```

3. перезапустите инстанс:
   - docker: `docker compose -f docs/examples/docker-compose.example.yml up -d --build`;
   - без docker: `pnpm install --frozen-lockfile`, затем запустите api так же, как в варианте 2.

## что изменено

| что | было | стало |
|:----|:-----|:------|
| адрес прослушивания | `0.0.0.0` | `127.0.0.1` (в docker-образе `0.0.0.0`, порт публикуется на `127.0.0.1`) |
| CORS | любой сайт (`*`) | только `CORS_URL`, иначе запрещён |
| авторизация при `API_KEY_URL` | анонимные запросы разрешены | ключ обязателен (`API_AUTH_REQUIRED=0` возвращает старое поведение) |
| исходящие запросы туннелей | любые адреса, 16 редиректов без проверки | только публичные unicast-адреса, проверяется каждое соединение, включая редиректы и сегменты hls |
| hls-адреса на `127.0.0.1` | ffmpeg скачивал их напрямую | идут через туннель и блокируются |
| ключи hls (`EXT-X-KEY`), субтитры hls | ffmpeg скачивал их напрямую | идут через туннель |
| ffmpeg | все протоколы, любые адреса | `-protocol_whitelist http,tcp,crypto`; все http-запросы ffmpeg идут через обработчик внутренних туннелей (`http_proxy`), поэтому адреса из dash-манифестов, редиректов и т. п. недоступны |
| туннели через `HTTP_PROXY`/`HTTPS_PROXY` и freebind | проверялся только первый адрес | проверяется каждый запрос и каждый редирект; запросы в обход прокси (`NO_PROXY`) — при соединении |
| `GET /` | отдавал git remote, ветку и коммит | не отдаёт |
| docker-образ | содержал `.git` | без `.git` |
| пример compose | watchtower с `docker.sock`, образ из ghcr | без watchtower, сборка из исходников, `cap_drop: ALL`, `no-new-privileges` |
| `API_ENV_FILE` | падал на `KEY=`, принимал `http://` | пустые значения и `#`-комментарии допустимы, удалённо только `https://` |

ограничения:

- если настроен `HTTP_PROXY`/`HTTPS_PROXY` или freebind, каждый запрос и редирект
  проверяется локальным dns перед отправкой, но потом адрес заново разрешает прокси
  (или freebind). если dns-ответ меняется между проверкой и соединением
  (dns rebinding), это не заметить.
- vpn- и прокси-клиенты в режиме «fake-ip» (dns отвечает адресами из `198.18.0.0/15`)
  ломают все туннели: такие адреса считаются непубличными. запускайте cobalt там,
  где dns отдаёт настоящие адреса.
- запросы обработчиков сервисов к api самих сервисов (youtube, vimeo и т. д.) идут
  без этой проверки — адреса в них задаёт cobalt или сам сервис.
