import { siteTypes } from '@airlink/schemas'

/** What runs where when a website is published. Everything it writes lies in `.site`, which visitors never see. */
export type SiteType = (typeof siteTypes)[number]
/** Websites get no public port. The daemon passes requests on to this one inside their own network. */
export const sitePort = 8080

const versions: Record<SiteType, { list: string[]; image: (v: string) => string }> = {
  static: { list: [], image: () => 'docker.io/library/nginx:stable-alpine' },
  build: { list: ['24', '22'], image: () => 'docker.io/library/nginx:stable-alpine' },
  php: { list: ['8.4', '8.5', '8.3', '8.2'], image: (v) => `docker.io/chialab/php:${v}-apache` },
  wordpress: { list: ['8.4', '8.3', '8.2'], image: (v) => `docker.io/chialab/php:${v}-apache` },
  node: { list: ['24', '22'], image: (v) => `docker.io/library/node:${v}-slim` },
  python: { list: ['3.13', '3.14', '3.12'], image: (v) => `docker.io/library/python:${v}-slim` },
}
export const versionsOf = (t: SiteType) => versions[t].list
const version = (t: SiteType, v: string) => (versions[t].list.includes(v) ? v : (versions[t].list[0] ?? ''))
export const runImage = (t: SiteType, v: string) => versions[t].image(version(t, v))
export const buildImage = (t: SiteType, v: string) =>
  t === 'build' ? versions.node.image(version('build', v)) : runImage(t, v)
export const allImages = () => [
  ...new Set(
    siteTypes.flatMap((t) => (versions[t].list.length ? versions[t].list : ['']).map((v) => runImage(t, v))),
  ),
]

const pages =
  /^(vite|react-scripts|@angular\/cli|astro|gatsby|@vue\/cli-service|parcel|@11ty\/eleventy|vitepress|vuepress|@docusaurus\/core|hexo|webpack|rollup|esbuild|preact-cli|@quasar\/app-vite)$/
const programs =
  /^(next|nuxt|express|fastify|koa|hapi|@hapi\/hapi|@nestjs\/core|@remix-run\/(node|serve)|@react-router\/(node|serve)|@sveltejs\/adapter-node|@astrojs\/node|hono|@hono\/node-server|socket\.io|ws)$/
/** Finds out what kind of website some files are. `files` are the names in the top folder. */
export function detectSite(files: string[], packageJson: string | null): SiteType {
  const has = (...n: string[]) => n.some((x) => files.includes(x))
  if (has('wp-load.php', 'wp-config.php', 'wp-content')) return 'wordpress'
  if (has('artisan', 'composer.json', 'index.php')) return 'php'
  if (has('package.json')) {
    let p: any = {}
    try {
      p = JSON.parse(packageJson ?? '{}') ?? {}
    } catch {
      /* The build will say what is wrong with it. */
    }
    const names = Object.keys({ ...p.dependencies, ...p.devDependencies })
    if (names.some((n) => programs.test(n))) return 'node'
    if (names.some((n) => pages.test(n))) return 'build'
    if (p.scripts?.start || p.main) return 'node'
    if (p.scripts?.build) return 'build'
  }
  if (has('manage.py', 'requirements.txt', 'pyproject.toml', 'app.py', 'wsgi.py', 'main.py')) return 'python'
  return 'static'
}

/** Values arrive as variables, so they can never become part of this script. */
export const publishScript = String.raw`set -e
cd /mnt/server
S=/mnt/server/.site
mkdir -p "$S"
export HOME="$S/tmp"
rm -rf "$HOME"; mkdir -p "$HOME"
trap 'rm -rf "$HOME"' EXIT
say() { printf '\n> %s\n' "$*"; }
fail() { printf '\nError: %s\n' "$*"; exit 1; }
script() { node -e 'const p=require("/mnt/server/package.json");process.exit(p.scripts&&p.scripts[process.argv[1]]?0:1)' "$1"; }
run() { say "$1"; sh -ec "$1"; }

empty=1
for f in * .[!.]*; do case "$f" in '*'|'.[!.]*'|.site) ;; *) empty= ;; esac; done

node_packages() {
  [ -f package.json ] || fail "There is no package.json in the top folder."
  export CI=1 npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  PM=npm
  if [ -f pnpm-lock.yaml ]; then PM=pnpm; elif [ -f yarn.lock ]; then PM=yarn; fi
  if [ $PM != npm ]; then
    mkdir -p "$HOME/bin"; export PATH="$HOME/bin:$PATH"
    corepack enable --install-directory "$HOME/bin" $PM 2>/dev/null || npm install --silent --prefix "$HOME/pm" $PM && [ -e "$HOME/bin/$PM" ] || ln -s "$HOME/pm/node_modules/.bin/$PM" "$HOME/bin/$PM"
  fi
  case $PM in
    pnpm) run "pnpm install --prod=false --no-frozen-lockfile" ;;
    yarn) run "yarn install" ;;
    *) if [ -f package-lock.json ]; then run "npm ci --include=dev" || run "npm install --include=dev"; else run "npm install --include=dev --no-package-lock"; fi ;;
  esac
  if [ -n "$SITE_BUILD" ]; then run "$SITE_BUILD"
  elif script build; then run "$PM run build"; fi
}
nginx_conf() { # nginx_conf FOLDER FALLBACK
  cat > "$S/nginx.conf" <<END
worker_processes 1;
pid /tmp/nginx.pid;
error_log /dev/stderr warn;
events { worker_connections 1024; }
http {
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  client_body_temp_path /tmp/a; proxy_temp_path /tmp/b; fastcgi_temp_path /tmp/c; uwsgi_temp_path /tmp/d; scgi_temp_path /tmp/e;
  log_format site '\$remote_addr "\$request" \$status \$body_bytes_sent';
  access_log /dev/stdout site;
  set_real_ip_from 0.0.0.0/0;
  real_ip_header X-Forwarded-For;
  sendfile on;
  server_tokens off;
  absolute_redirect off;
  gzip on; gzip_vary on; gzip_proxied any; gzip_min_length 1000;
  gzip_types text/css text/plain application/javascript text/javascript application/json application/xml image/svg+xml application/wasm;
  server {
    listen $SITE_PORT;
    root "/home/container/$1";
    index index.html index.htm;
    error_page 404 /404.html;
    location ~ /\.(?!well-known/) { return 404; }
    location / { try_files \$uri \$uri/ \$uri.html $2; }
  }
}
END
  printf '%s\n' "exec nginx -e /dev/stderr -c /home/container/.site/nginx.conf -g 'daemon off;'" > "$S/run.sh"
}
php_conf() { # php_conf FOLDER
  cat > "$S/apache.conf" <<END
ServerRoot /etc/apache2
ServerName localhost
Listen $SITE_PORT
DefaultRuntimeDir /tmp
PidFile /tmp/apache.pid
Mutex file:/tmp default
Timeout 300
KeepAlive On
ErrorLog /dev/stderr
LogLevel warn
IncludeOptional mods-enabled/*.load
IncludeOptional mods-available/remoteip.load
IncludeOptional mods-available/headers.load
IncludeOptional mods-available/expires.load
IncludeOptional mods-enabled/*.conf
RemoteIPHeader X-Forwarded-For
RemoteIPInternalProxy 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10
LogFormat "%a \"%r\" %>s %O" site
CustomLog /dev/stdout site
ServerTokens Prod
ServerSignature Off
TraceEnable Off
AddDefaultCharset UTF-8
SetEnvIf X-Forwarded-Proto https HTTPS=on
<FilesMatch "\.php$">
  SetHandler application/x-httpd-php
</FilesMatch>
DirectoryIndex index.php index.html
DocumentRoot "/home/container/$1"
<Directory />
  Options FollowSymLinks
  AllowOverride None
  Require all denied
</Directory>
<Directory "/home/container/$1">
  Options -Indexes +FollowSymLinks
  AllowOverride All
  Require all granted
</Directory>
<LocationMatch "/\.(?!well-known/)">
  Require all denied
</LocationMatch>
php_value upload_max_filesize 128M
php_value post_max_size 128M
php_value memory_limit 256M
php_value max_execution_time 120
php_admin_value upload_tmp_dir /tmp
php_admin_value session.save_path /tmp
php_admin_flag expose_php off
END
  printf '%s\n' 'exec apache2 -DFOREGROUND -f /home/container/.site/apache.conf' > "$S/run.sh"
}
run_with() { # run_with COMMAND
  say "Start command: $1"
  case "$1" in *[\;\&\|\<\>\(]*) printf '%s\n' "$1" > "$S/run.sh" ;; *) printf 'exec env %s\n' "$1" > "$S/run.sh" ;; esac
}

case "$SITE_TYPE" in
static)
  if [ -n "$empty" ]; then
    cat > index.html <<'END'
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width" />
    <title>It works</title>
    <style>
      body { font: 17px/1.6 system-ui, sans-serif; display: grid; place-content: center; min-height: 100vh; margin: 0; text-align: center; color-scheme: light dark; }
    </style>
  </head>
  <body>
    <h1>It works</h1>
    <p>Replace index.html with your own pages.</p>
  </body>
</html>
END
  fi
  dir="$SITE_ROOT"
  if [ -z "$dir" ] && [ ! -f index.html ]; then
    for d in public dist build out www htdocs _site; do [ -f "$d/index.html" ] && { dir=$d; break; }; done
  fi
  nginx_conf "$dir" "=404"
  say "Website folder: /$dir"
  ;;
build)
  node_packages
  dir="$SITE_ROOT"
  if [ -z "$dir" ]; then
    for d in dist dist/*/browser dist/* build out _site .output/public docs/.vitepress/dist .vitepress/dist www public; do
      [ -f "$d/index.html" ] && { dir=$d; break; }
    done
  fi
  [ -n "$dir" ] && [ -f "$dir/index.html" ] || fail "The build finished, but there is no folder with an index.html. Enter it under Settings."
  # Apps with one page answer every address with it. A project with its own 404 page does not want that.
  if [ -f "$dir/404.html" ]; then nginx_conf "$dir" "=404"; else nginx_conf "$dir" "/index.html"; fi
  say "Website folder: /$dir"
  ;;
wordpress|php)
  if [ "$SITE_TYPE" = wordpress ] && [ ! -f wp-load.php ]; then
    [ -n "$empty" ] || fail "WordPress needs an empty folder. Delete the files first."
    say "Downloading WordPress"
    curl -fsSL --retry 3 -o "$HOME/wp.tar.gz" https://wordpress.org/latest.tar.gz
    tar -xzf "$HOME/wp.tar.gz" --strip-components=1 --no-same-owner
  fi
  if [ "$SITE_TYPE" = wordpress ] && [ ! -f wp-config.php ]; then
    if [ -z "$WP_DB_HOST" ]; then
      say "Adding SQLite, because no database is used"
      curl -fsSL --retry 3 -o "$HOME/db.zip" https://downloads.wordpress.org/plugin/sqlite-database-integration.zip
      unzip -q "$HOME/db.zip" -d wp-content/plugins
      sed 's#{SQLITE_IMPLEMENTATION_FOLDER_PATH}#/home/container/wp-content/plugins/sqlite-database-integration#; s#{SQLITE_PLUGIN}#sqlite-database-integration/load.php#' wp-content/plugins/sqlite-database-integration/db.copy > wp-content/db.php
      ln -sfn /mnt/server /home/container 2>/dev/null || true
    fi
    php -r '
      $q = fn($k) => var_export((string) getenv($k), true);
      $r = fn() => var_export(bin2hex(random_bytes(32)), true);
      $o = "<?php\n";
      if (!getenv("WP_DB_HOST")) putenv("WP_DB_NAME=wordpress");
      foreach (["DB_NAME" => "WP_DB_NAME", "DB_USER" => "WP_DB_USER", "DB_PASSWORD" => "WP_DB_PASSWORD", "DB_HOST" => "WP_DB_HOST"] as $k => $v) $o .= "define(\"$k\", " . $q($v) . ");\n";
      $o .= "define(\"DB_CHARSET\", \"utf8mb4\");\ndefine(\"DB_COLLATE\", \"\");\n";
      foreach (["AUTH_KEY","SECURE_AUTH_KEY","LOGGED_IN_KEY","NONCE_KEY","AUTH_SALT","SECURE_AUTH_SALT","LOGGED_IN_SALT","NONCE_SALT"] as $k) $o .= "define(\"$k\", " . $r() . ");\n";
      $o .= "\$table_prefix = \"wp_\";\ndefine(\"WP_DEBUG\", false);\ndefine(\"FS_METHOD\", \"direct\");\n";
      $o .= "// The website answers under each of its names. The panel only passes known names on.\nif (!empty(\$_SERVER[\"HTTP_HOST\"])) {\n  \$airlink = (!empty(\$_SERVER[\"HTTPS\"]) ? \"https://\" : \"http://\") . \$_SERVER[\"HTTP_HOST\"];\n  define(\"WP_HOME\", \$airlink);\n  define(\"WP_SITEURL\", \$airlink);\n}\n";
      $o .= "if (!defined(\"ABSPATH\")) define(\"ABSPATH\", __DIR__ . \"/\");\nrequire_once ABSPATH . \"wp-settings.php\";\n";
      file_put_contents("wp-config.php", $o);'
    chmod 640 wp-config.php
    if [ -n "$WP_USER" ]; then
      say "Setting up WordPress"
      php -d display_errors=stderr -r '
        define("WP_INSTALLING", true);
        $_SERVER["HTTP_HOST"] = getenv("WP_HOST") ?: "localhost";
        if (getenv("WP_HTTPS")) $_SERVER["HTTPS"] = "on";
        $_SERVER["REQUEST_URI"] = "/"; $_SERVER["SERVER_PROTOCOL"] = "HTTP/1.1";
        require "wp-load.php";
        require ABSPATH . "wp-admin/includes/upgrade.php";
        if (is_blog_installed()) exit("WordPress is ready.\n");
        // There is no mail server here.
        add_filter("pre_wp_mail", "__return_false");
        wp_install(getenv("WP_TITLE") ?: "WordPress", getenv("WP_USER"), getenv("WP_MAIL"), true, "", getenv("WP_PASSWORD"));
        echo "WordPress is ready.\n";' > "$HOME/setup.log" 2>&1 || true
      # WordPress reports most errors as a web page and still ends normally.
      if grep -q "WordPress is ready." "$HOME/setup.log"; then echo "WordPress is ready."
      else
        sed '/<style/,/<\/style>/d; s/<[^>]*>//g' "$HOME/setup.log" | grep '[^[:space:]]' | tail -8
        rm -f wp-config.php; fail "WordPress could not be set up. If it uses a database, check that the node reaches it."
      fi
    fi
  fi
  if [ -f composer.json ]; then export COMPOSER_ALLOW_SUPERUSER=1; run "composer install --no-dev --no-interaction --no-progress --optimize-autoloader"; fi
  if [ -n "$SITE_BUILD" ]; then run "$SITE_BUILD"; fi
  dir="$SITE_ROOT"
  if [ -z "$dir" ] && [ "$SITE_TYPE" = php ] && [ ! -f index.php ]; then
    for d in public web htdocs www; do [ -f "$d/index.php" ] && { dir=$d; break; }; done
  fi
  [ -z "$empty" ] || [ "$SITE_TYPE" = wordpress ] || printf '<?php\necho "It works. PHP " . PHP_VERSION;\n' > index.php
  php_conf "$dir"
  say "Website folder: /$dir"
  ;;
node)
  node_packages
  cmd="$SITE_START"
  if [ -z "$cmd" ]; then
    if script start; then cmd="npm run start"
    elif [ -f .output/server/index.mjs ]; then cmd="node .output/server/index.mjs"
    elif [ -f dist/server/entry.mjs ]; then cmd="node dist/server/entry.mjs"
    elif [ -d .next ]; then cmd="node_modules/.bin/next start"
    else
      main=$(node -p 'require("/mnt/server/package.json").main||""')
      for f in "$main" server.js index.js app.js server.mjs index.mjs build/index.js dist/index.js; do [ -n "$f" ] && [ -f "$f" ] && { cmd="node $f"; break; }; done
    fi
  fi
  [ -n "$cmd" ] || fail "It is not clear how to start this. Enter a start command under Settings."
  run_with "$cmd"
  ;;
python)
  export PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_ROOT_USER_ACTION=ignore PIP_NO_CACHE_DIR=1
  rm -rf .site/packages
  if [ -f requirements.txt ]; then run "python3 -m pip install --quiet --target .site/packages -r requirements.txt"
  elif [ -f pyproject.toml ]; then run "python3 -m pip install --quiet --target .site/packages ."; fi
  export PYTHONPATH=/mnt/server/.site/packages:/mnt/server
  if [ -n "$SITE_BUILD" ]; then run "$SITE_BUILD"; fi
  cmd="$SITE_START"
  if [ -z "$cmd" ]; then
    mod=
    for f in app main wsgi server; do [ -f "$f.py" ] && { mod=$f; break; }; done
    if [ -f manage.py ]; then
      for f in */wsgi.py; do [ -f "$f" ] && { app="$(dirname "$f").wsgi:application"; break; }; done
      tool=gunicorn
    elif [ -z "$mod" ]; then fail "There is no app.py or main.py. Enter a start command under Settings."
    elif grep -qiE 'fastapi|starlette' "$mod.py" requirements.txt 2>/dev/null; then app="$mod:app"; tool=uvicorn
    elif grep -qiE 'flask|bottle|falcon|django' "$mod.py" 2>/dev/null; then app="$mod:app"; grep -qE '^application *=' "$mod.py" && app="$mod:application"; tool=gunicorn
    else cmd="python3 $mod.py"; fi
    if [ -z "$cmd" ]; then
      python3 -m pip install --quiet --target .site/packages $tool 2>/dev/null || true
      if [ $tool = uvicorn ]; then cmd="python3 -m uvicorn $app --host 0.0.0.0 --port $SITE_PORT --proxy-headers --forwarded-allow-ips=*"
      else cmd="python3 -m gunicorn $app --bind 0.0.0.0:$SITE_PORT --worker-tmp-dir /tmp --access-logfile -"; fi
    fi
  fi
  run_with "$cmd"
  ;;
*) fail "Unknown kind of website" ;;
esac
# The first program in a container ignores a normal stop signal, so a shell passes it on.
cat > "$S/start.sh" <<'END'
cd /home/container || exit 1
sh .site/run.sh & p=$!
trap 'kill $p 2>/dev/null; wait $p; exit 0' TERM INT
wait $p
END
say "Done"
`
