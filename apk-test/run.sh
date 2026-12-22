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
ROOM=$(curl -s -X POST http://localhost:3000/api/chat/self -H "authorization: Bearer $TOKEN" | grep -oE '"(roomId|id)":[0-9]+' | head -1 | grep -oE '[0-9]+$'); echo "room $ROOM" >> $O/log.txt
# The same intents a tapped notification sends: Firebase's own (launcher intent + extras) and the app's own.
fcm() { adb shell am start -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n $PKG/.MainActivity -f 0x14000000 --es google.message_id "m$RANDOM" "$@" >/dev/null; }
own() { adb shell am start -n $PKG/.AppActivity -f 0x34000000 --el chatRoomId $ROOM >/dev/null; }
home() { adb shell input keyevent KEYCODE_HOME; sleep 2; }
back() { python3 apk-test/icon.py "Credence Chat"; sleep 6; python3 apk-test/icon.py CredenceHR; sleep 6; }
rec warm
home; fcm --es roomId $ROOM --es type chat_message; sleep 7; shot 1-warm-fcm-chat
back; home; fcm --es type leave_request --es relatedType leave --es relatedId 1; sleep 7; shot 2-warm-fcm-alert
back; home; own; sleep 7; shot 3-warm-own-chat
stop warm
for k in chat alert own; do
  adb shell am force-stop $PKG; home; rec cold-$k
  case $k in chat) fcm --es roomId $ROOM --es type chat_message;; alert) fcm --es type leave_request --es relatedType leave --es relatedId 1;; own) own;; esac
  sleep 17; shot 4-cold-$k; stop cold-$k
done
python3 apk-test/icon.py CredenceHR; sleep 6; shot 5-hr-icon; python3 apk-test/icon.py "Credence Chat"; sleep 6; shot 6-chat-icon
adb shell dumpsys activity recents | grep -E "Recent #" > $O/recents.txt
adb logcat -d -s AndroidRuntime:E > $O/crash.txt
exit 0
