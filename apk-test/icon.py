# Taps a home-screen app icon by its label through the launcher's app list
# (a real launcher tap, the same as a finger). Exit 1 if not found.
import re, subprocess, sys, time
label = sys.argv[1]
only_tap = len(sys.argv) > 2 and sys.argv[2] == 'here'
def sh(*a): return subprocess.run(['adb', 'shell', *a], capture_output=True, text=True).stdout
def find():
    sh('uiautomator', 'dump', '/sdcard/ui.xml')
    xml = subprocess.run(['adb', 'exec-out', 'cat', '/sdcard/ui.xml'], capture_output=True, text=True).stdout
    for m in re.finditer(r'<node [^>]*>', xml):
        n = m.group(0)
        t = re.search(r' text="([^"]*)"', n); d = re.search(r' content-desc="([^"]*)"', n)
        if (t and t.group(1) == label) or (d and d.group(1) == label):
            b = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', n)
            if b:
                x1, y1, x2, y2 = map(int, b.groups()); return (x1 + x2) // 2, (y1 + y2) // 2
    return None
if only_tap:
    p = find()
else:
    sh('input', 'keyevent', 'KEYCODE_HOME'); time.sleep(1.2)
    p = find()
    if not p:
        sh('input', 'swipe', '540', '1700', '540', '300', '500'); time.sleep(2)
        p = find()
if not p:
    subprocess.run(['adb','pull','/sdcard/ui.xml','out/ui-miss-%s.xml' % label.replace(' ','_')], capture_output=True)
    sys.exit(1)
sh('input', 'tap', str(p[0]), str(p[1]))
