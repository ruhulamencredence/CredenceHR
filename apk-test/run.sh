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

rec() { adb shell screenrecord --size 540x1200 --bit-rate 3000000 --time-limit 100 /sdcard/$1.mp4 & REC=$!; sleep 1.5; }
stop() { adb shell pkill -INT screenrecord; sleep 3; wait $REC 2>/dev/null; adb pull /sdcard/$1.mp4 $O/$1.mp4 >/dev/null; }
tap() { echo "$(date +%s.%N) $1" >> $O/log.txt; python3 apk-test/icon.py "$1" || echo "icon $1 not found" >> $O/log.txt; sleep 5; }
rec warm
tap "Credence Chat"; tap CredenceHR; tap CredenceHR; tap "Credence Chat"; tap "Credence Chat"; tap CredenceHR
stop warm
shot after-warm; adb shell dumpsys activity recents | grep -E "Recent #" > $O/recents.txt
for c in "Credence Chat" CredenceHR; do
  adb shell am force-stop $PKG; sleep 2
  n=cold-${c// /}; rec $n; tap "$c"; sleep 12; stop $n
done
adb logcat -d -v time -s CoverT:* > $O/cover.txt; adb logcat -d -s AndroidRuntime:E > $O/crash.txt
exit 0
