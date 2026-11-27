#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd "$HOME/Zeal-Rob-run"
for tool in git node npm pm2 flock; do command -v "$tool" >/dev/null || { echo "Outil absent: $tool"; exit 1; }; done
exec 9>"$HOME/.zeal-deploy.lock"
flock -n 9 || { echo 'Un deploiement est deja en cours.'; exit 1; }
[[ $(git branch --show-current) == main ]] || { echo 'Le serveur doit etre sur main.'; exit 1; }
git fetch origin main
git merge-base --is-ancestor HEAD origin/main || { echo 'Historique divergent : intervention necessaire.'; exit 1; }
runtime=(.env seen_ids.json seen_ids_by_channel.json vente_sessions.json raid_panel.json raid_registrations.json raid_alerts.json channel_locks.json ticket_system.json)
protected=("${runtime[@]}" logs/bot.stdout.log logs/bot.stderr.log)
# Keep the host's lockfile in the backup, but deploy the repository version.
# Restoring it after npm ci would put the code and dependency versions out of sync.
backup_paths=("${protected[@]}" package-lock.json)
# Refuse to overwrite changes to application code on the host.
while IFS= read -r path; do
  allowed=false
  for item in "${backup_paths[@]}"; do [[ "$path" != "$item" ]] || allowed=true; done
  $allowed || { echo "Modification serveur a conserver manuellement: $path"; exit 1; }
done < <(git diff --name-only HEAD)
pm2 describe discord-bot >/dev/null || { echo 'Processus PM2 discord-bot introuvable.'; exit 1; }
backup=$(mktemp -d "$HOME/zeal-backup-$(date +%Y%m%d-%H%M%S)-XXXXXX")
git rev-parse HEAD > "$backup/commit.txt"
echo "Sauvegarde privee: $backup"
pm2 stop discord-bot
restore_data() {
  for path in "${protected[@]}"; do
    if [[ -f "$backup/$path" ]]; then mkdir -p "$(dirname "$path")"; cp -p "$backup/$path" "$path"; fi
  done
}
failed() {
  trap - ERR
  pm2 stop discord-bot >/dev/null 2>&1 || true
  restore_data
  echo "ECHEC. Donnees restaurees. Le bot reste arrete pour eviter un demarrage incomplet. Sauvegarde: $backup" >&2
  exit 1
}
trap failed ERR
for path in "${backup_paths[@]}"; do
  if [[ -f "$path" ]]; then mkdir -p "$backup/$(dirname "$path")"; cp -p "$path" "$backup/$path"; fi
done
for path in "${backup_paths[@]}"; do
  if git ls-files --error-unmatch -- "$path" >/dev/null 2>&1; then git restore --source=HEAD --staged --worktree -- "$path"; fi
done
git merge --ff-only origin/main
restore_data
[[ -s .env ]] || { echo 'Fichier .env absent ou vide.'; false; }
npm ci --omit=dev
while IFS= read -r -d '' file; do node --check "$file"; done < <(find src -name '*.js' -type f -print0)
# Validate command payloads without logging in or publishing messages.
node --input-type=module -e 'import { readdirSync } from "node:fs"; for (const f of readdirSync("src/commands").filter(f=>f.endsWith(".js"))) { const m=await import("./src/commands/"+f); m.default.data.toJSON(); }'
pm2 restart discord-bot --update-env
sleep 5
pm2 jlist | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const p=JSON.parse(s).find(p=>p.name==="discord-bot");if(!p||p.pm2_env.status!=="online")process.exit(1);});'
pm2 save
trap - ERR
echo 'Mise a jour terminee. Les commandes Discord sont synchronisees au demarrage du bot.'
pm2 status discord-bot
