#!/usr/bin/env bash
# Проверка ИИ-помощника (Gemini) и связи сайта с CRM. Ключи на экран не выводит.
#   bash /var/www/beengo/admin/deploy/diagnose.sh
ENV="${ENV_FILE:-/etc/beengo-admin.env}"
CRM_DIR="${CRM_DIR:-/home/deploy/crm_beengoclient}"
get() { grep "^$1=" "$ENV" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r'; }
[ -f "$ENV" ] || { echo "Нет файла $ENV — админка не установлена"; exit 1; }

echo "=== Gemini ==="
K="$(get GEMINI_API_KEY)"; GB="$(get GEMINI_BASE_URL)"; GB="${GB:-https://generativelanguage.googleapis.com/v1beta}"
if [ -z "$K" ]; then
  echo "  ✗ ключ не вписан (строка GEMINI_API_KEY пустая)"
else
  echo "  ключ: начинается с «${K:0:4}», длина ${#K} (ключ Google AI Studio: начинается с «AIza», длина 39)"
  case "$K" in *" "*|*'"'*|*"'"*) echo "  ✗ в ключе есть пробел или кавычки — нужно вписать без них";; esac
  R="$(curl -s --max-time 15 "$GB/models?pageSize=1" -H "x-goog-api-key: $K")"
  if printf '%s' "$R" | grep -q '"models"'; then
    echo "  ✓ Google принял ключ — помощник Gemini работает (в админке нажмите «Проверить»)"
  else
    M="$(printf '%s' "$R" | tr -d '\n' | grep -o '"message": *"[^"]*"' | head -1 | sed 's/"message": *//')"
    echo "  ✗ Google не принял ключ: ${M:-нет ответа}"
    echo "  → Создайте новый ключ на aistudio.google.com/apikey («Create API key») и впишите его заново."
  fi
fi
unset K R M

echo
echo "=== CRM ==="
U="$(get CRM_URL)"; T="$(get CRM_TOKEN)"
echo "  адрес: ${U:-не указан}; ключ в настройках сайта: $([ -n "$T" ] && echo "есть (длина ${#T})" || echo нет)"
same=""; inrun=""; checked=""
if [ -d "$CRM_DIR" ] && command -v docker >/dev/null; then
  checked=1
  C="$(cd "$CRM_DIR" && docker compose exec -T app printenv SITE_LEADS_TOKEN 2>/dev/null | tr -d '\r')"
  if [ -z "$C" ]; then echo "  ✗ работающая CRM не видит ключ SITE_LEADS_TOKEN"
  elif [ "$C" = "$T" ]; then echo "  ✓ ключи на сайте и в CRM совпадают"; same=1
  else echo "  ✗ ключи на сайте и в CRM разные"; fi
  unset C
  infolder="$(cd "$CRM_DIR" && grep -rl site-leads . 2>/dev/null | grep -v node_modules | wc -l)"
  inrun="$(cd "$CRM_DIR" && docker compose exec -T app sh -c 'grep -rl site-leads . 2>/dev/null | grep -v node_modules | wc -l' 2>/dev/null | tr -d '\r ')"
  echo "  приёмник заявок в коде папки CRM: $infolder файл(ов); в работающей CRM: ${inrun:-?} файл(ов)"
  if [ "${infolder:-0}" -gt 0 ] && [ "${inrun:-0}" = 0 ]; then echo "  → Код обновлён, но CRM не пересобрана: cd $CRM_DIR && docker compose up -d --build app"; fi
  if [ "${infolder:-0}" = 0 ]; then echo "  → Приёмника заявок в коде CRM нет: попросите в чате CRM добавить его и обновить код на сервере."; fi
fi
if [ -n "$U" ]; then
  P="$(mktemp)"
  code=$(curl -s -o "$P" -w '%{http_code}' --max-time 10 -X POST "$U" -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d '{}')
  echo "  ответ CRM на пустую заявку с ключом: $code $(head -c 160 "$P" | tr -d '\n')"
  case "$code" in
    401|403)
      if [ -n "$same" ] && [ "${inrun:-0}" != 0 ]; then
        echo "  → Ключи совпадают и приёмник есть, но CRM всё равно требует вход. Напишите в чате CRM:"
        echo "    «Адрес /api/site-leads закрыт общей проверкой входа (ответ 401 Not authenticated)."
        echo "     Исключи его из проверки входа — там своя проверка по ключу SITE_LEADS_TOKEN»."
      elif [ -n "$checked" ]; then echo "  → CRM не принимает ключ — см. строки выше (✗)."
      else echo "  → CRM не принимает ключ: либо ключ в настройках сайта не тот, либо адрес закрыт общей проверкой входа CRM. Уточните в чате CRM."; fi ;;
    400|422) echo "  ✓ CRM приняла ключ (пустую заявку она справедливо отклонила). Заявки, которые ждут на сервере, уйдут в CRM в течение 5 минут." ;;
    2??) echo "  ✓ CRM отвечает. Она приняла даже пустую заявку — удалите её в CRM." ;;
    404) echo "  → По этому адресу приёмника нет. Узнайте точный адрес в чате CRM." ;;
    000) echo "  → CRM не отвечает по этому адресу. Проверьте, что она запущена: cd $CRM_DIR && docker compose ps" ;;
  esac
  rm -f "$P"
fi
unset T U
