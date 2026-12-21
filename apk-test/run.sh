#!/usr/bin/env bash
# One APK variant through the icon scenario. Usage: run.sh <name> <apk>
set -u
N=$1; APK=$2; O=out/$N; mkdir -p $O
PKG=com.mprtracker.app
adb uninstall $PKG >/dev/null 2>&1
adb install -r -g "$APK" || exit 1
adb reverse tcp:3000 tcp:3000
shot() { adb exec-out screencap -p > "$O/$1.png"; }
burst() { for i in $(seq -w 1 $2); do shot "$1-$i"; sleep 0.25; done; }
recents() { adb shell dumpsys activity recents | grep -E "Recent #|realActivity|isExcluded|affinity=" > "$O/$1-recents.txt"; }

# First open from the CredenceHR icon, then sign in.
python3 apk-test/icon.py CredenceHR || echo "first icon not found" >> $O/log.txt; sleep 4; adb shell pidof $PKG >/dev/null || adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n $PKG/.MainActivity
sleep 10
PID=$(adb shell pidof $PKG | tr -d '\r')
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
node apk-test/login.mjs 9222 "$TOKEN" "$USERJSON" || echo "login failed"
sleep 3; python3 apk-test/icon.py "Not now" here || echo "no Not now" >> $O/log.txt; sleep 2; shot 00-signed-in

adb shell screenrecord --bit-rate 4000000 --time-limit 120 /sdcard/run.mp4 &
REC=$!
sleep 1
for c in hr chat; do
  adb shell am force-stop $PKG; sleep 2
  if [ $c = hr ]; then L=CredenceHR; else L="Credence Chat"; fi
  python3 apk-test/icon.py "$L" || echo "icon $L not found" >> $O/log.txt
  for i in $(seq -w 1 20); do shot cold-$c-$i; sleep 0.3; done; sleep 5; shot cold-$c-z
done
adb shell pkill -INT screenrecord; sleep 4; wait $REC 2>/dev/null
adb pull /sdcard/run.mp4 $O/run.mp4 >/dev/null
exit 0
