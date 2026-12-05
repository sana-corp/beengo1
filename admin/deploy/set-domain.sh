#!/usr/bin/env bash
# Переводит сайт Beengo на новый домен одной командой (на сервере под root):
#   bash /var/www/beengo/admin/deploy/set-domain.sh НОВЫЙ-ДОМЕН [СТАРЫЙ-ДОМЕН]
# Что делает:
#   1) проверяет, что домен уже указывает на этот сервер (записи A в DNS);
#   2) настраивает Caddy: сайт и админка на новом домене, HTTPS-сертификат Caddy получит сам,
#      www и старый домен (если указан) переадресуются на новый;
#   3) меняет адрес сайта в настройках админки (SITE_URL) и перезапускает её.
set -euo pipefail
clean() { local d="${1,,}"; d="${d#http://}"; d="${d#https://}"; d="${d%%/*}"; echo "${d#www.}"; }
NEW="$(clean "${1:-}")"; OLD="$(clean "${2:-}")"
if [ -z "$NEW" ]; then echo "Укажите домен, например: bash $0 beengostudy.com beengoclient.com"; exit 1; fi
DIR="$(cd "$(dirname "$0")" && pwd)"

echo "1) Проверяю DNS"
IP="$(curl -4 -s --max-time 6 https://api.ipify.org || true)"
echo "   IP этого сервера: ${IP:-не удалось узнать}"
ok=1
for d in "$NEW" "www.$NEW"; do
  got="$(getent ahostsv4 "$d" | awk 'NR==1{print $1}' || true)"
  if [ -z "$got" ]; then echo "   ✗ $d — пока не найден в DNS"; ok=0
  elif [ -n "$IP" ] && [ "$got" != "$IP" ]; then echo "   ✗ $d указывает на $got, а должен на $IP"; ok=0
  else echo "   ✓ $d → $got"; fi
done
[ $ok = 1 ] || echo "   DNS ещё не готов: Caddy сам получит сертификат, когда записи заработают (обычно 5–30 минут после изменения)."

echo "2) Настраиваю Caddy"
python3 "$DIR/caddy-beengo.py" "$NEW" ${OLD:+"$OLD"} > /dev/null
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > /tmp/caddy-check.log 2>&1; then
  cp /etc/caddy/Caddyfile.bak /etc/caddy/Caddyfile
  echo "   ✗ Ошибка в настройках Caddy — вернул прежние. Подробности: /tmp/caddy-check.log"; exit 1
fi
systemctl reload caddy && echo "   ✓ $NEW — сайт и админка${OLD:+; $OLD → переадресация на $NEW}"

echo "3) Админка"
if [ -f /etc/beengo-admin.env ]; then
  if grep -q '^SITE_URL=' /etc/beengo-admin.env; then sed -i "s#^SITE_URL=.*#SITE_URL=https://$NEW#" /etc/beengo-admin.env
  else echo "SITE_URL=https://$NEW" >> /etc/beengo-admin.env; fi
  if systemctl restart beengo-admin 2>/dev/null; then echo "   ✓ SITE_URL=https://$NEW, админка перезапущена"
  else echo "   ✗ Админка не запустилась: journalctl -u beengo-admin -n 30 --no-pager"; fi
else
  echo "   Админка ещё не установлена (нет /etc/beengo-admin.env) — установите её по admin/README.md"
fi

echo
echo "Готово. Через пару минут откройте https://$NEW и https://$NEW/admin/"
echo "Проверка (должно быть 200):"
echo "  for u in / /admin/ /data/site-texts.js; do echo \"\$u \$(curl -s -o /dev/null -w '%{http_code}' https://$NEW\$u)\"; done"
