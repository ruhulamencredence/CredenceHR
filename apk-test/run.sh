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

adb shell screenrecord --bit-rate 4000000 --time-limit 170 /sdcard/run.mp4 &
REC=$!
sleep 1
step() { # name label
  python3 apk-test/icon.py "$2" || echo "icon $2 not found" >> $O/log.txt
  sleep 4; shot "$1-z"; recents "$1"
}
step 01-hr-icon CredenceHR
step 02-chat-icon "Credence Chat"
step 03-hr-icon CredenceHR
step 04-chat-icon "Credence Chat"
adb shell input keyevent KEYCODE_APP_SWITCH; sleep 2.5; shot 04r-recents-in-chat; adb shell input keyevent KEYCODE_HOME; sleep 1
step 05-hr-icon CredenceHR
# Recent apps
adb shell input keyevent KEYCODE_APP_SWITCH; sleep 2.5; shot 06-recents; recents 06
# Swipe the app away there, then open it cold from the icon.
python3 apk-test/icon.py "Clear all" here || { echo "no Clear all (swipe)" >> $O/log.txt; adb shell input swipe 540 1170 540 60 120; sleep 1.5; shot 07-swipe1; adb shell input swipe 540 1400 540 100 200; }; sleep 2; shot 07-after-clear
adb shell input keyevent KEYCODE_HOME; sleep 1
echo "pid after clear: $(adb shell pidof $PKG)" >> $O/log.txt; adb shell dumpsys activity recents | grep -c "realActivity=com.mprtracker" >> $O/log.txt
sleep 1
python3 apk-test/icon.py CredenceHR || echo "icon CredenceHR not found (cold)" >> $O/log.txt
for i in $(seq -w 1 16); do shot 08-cold-$i; sleep 0.4; done; sleep 4; shot 08-cold-z; recents 08
adb shell pkill -INT screenrecord; sleep 4; wait $REC 2>/dev/null
adb pull /sdcard/run.mp4 $O/run.mp4 >/dev/null
adb shell dumpsys activity activities | grep -E "Task|Hist" | head -40 > $O/activities.txt
