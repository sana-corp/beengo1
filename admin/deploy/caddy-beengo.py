# Настраивает Caddy для сайта Beengo: сайт + админка на основном домене (HTTPS Caddy получает сам),
# www и старые домены — постоянная переадресация на основной.
#   python3 caddy-beengo.py ОСНОВНОЙ-ДОМЕН [СТАРЫЙ-ДОМЕН ...]
# Без аргументов — beengoclient.com. Остальные сайты в Caddyfile не трогает.
# Перед изменением делает копию /etc/caddy/Caddyfile.bak
import os, shutil, re, sys

def clean(d):
    d = d.strip().lower()
    d = re.sub(r'^https?://', '', d).split('/')[0]
    return re.sub(r'^www\.', '', d)

args = [clean(a) for a in sys.argv[1:] if a.strip()]
main = args[0] if args else 'beengoclient.com'
old = [d for d in dict.fromkeys(args[1:]) if d != main]
for d in [main] + old:
    if not re.fullmatch(r'[a-z0-9-]+(\.[a-z0-9-]+)+', d):
        sys.exit('Неверный домен: ' + d)

# блоки, которые заменяем: прежние блоки Beengo и всё, что относится к этим доменам
mine = {main, 'www.' + main, 'beengoclient.com', 'www.beengoclient.com'} | set(old) | {'www.' + d for d in old}
def ours(head):
    if ':8088' in head:
        return True
    addrs = [re.sub(r'^https?://', '', a).split(':')[0].split('/')[0] for a in re.split(r'[\s,]+', head.strip()) if a]
    return any(a in mine for a in addrs)

p = os.environ.get('CADDYFILE', '/etc/caddy/Caddyfile')
shutil.copy(p, p + '.bak')
out = []; blk = []; d = 0
for line in open(p).read().splitlines(keepends=True):
    if d == 0 and not blk and '{' not in line:
        if 'Beengo' not in line:
            out.append(line)
        continue
    blk.append(line); d += line.count('{') - line.count('}')
    if d == 0:
        if not ours(blk[0].split('{')[0]):
            out += blk
        blk = []

redirects = ', '.join(['www.' + main] + [x for d in old for x in (d, 'www.' + d)])
s = ''.join(out).rstrip() + f'''

# ---- Beengo Study ----
{main} {{
    encode zstd gzip
    @admin path /admin /admin/* /api/* /data/* /uploads/*
    handle @admin {{
        reverse_proxy 127.0.0.1:3100
    }}
    handle {{
        root * /var/www/beengo
        @hidden path /.git* /preview* /admin* /beengo-site.zip
        respond @hidden 404
        @static path *.webp *.png *.jpg *.svg *.mp4 *.css *.js *.woff2
        header @static Cache-Control "public, max-age=86400"
        file_server
    }}
}}
{redirects} {{
    redir https://{main}{{uri}} permanent
}}
'''
open(p, 'w').write(s.lstrip('\n'))
print(s)
