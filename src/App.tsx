/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useLayoutEffect, useRef, Suspense, lazy } from 'react';
import { Capacitor } from '@capacitor/core';
import { RefreshCw, ArrowLeft, X, Car } from 'lucide-react';
import { User, ClaimsNavRequest, AdminNavRequest, JobsNavRequest, AdminModuleKey, DashboardNavRequest, LeaveNavRequest, chatAllowed } from './types';
import { AuthScreen } from './components/AuthScreen';
import { Navbar } from './components/Navbar';
import { GlobalSidebar } from './components/GlobalSidebar';
// UserPanel/AdminPanel are the two heaviest branches of the app (PDF export,
// Leaflet maps, Excel import/export, etc. all live under one of these two) —
// lazy-loading them means the Login screen only has to download/parse the
// small shared shell first, instead of that code being forced into the same
// eagerly-loaded bundle every visitor's phone has to fetch before they can
// even see the login form. See the Suspense fallback below for what shows
// during the brief gap while a panel's own chunk downloads after login.
// Opened from the avatar / the Assistant button — not part of the first download.
const ProfilePage = lazy(retryImport(() => import('./components/ProfilePage').then(m => ({ default: m.ProfilePage }))));
const AiAssistant = lazy(retryImport(() => import('./components/AiAssistant').then(m => ({ default: m.AiAssistant }))));
// The Dashboard's code starts downloading the moment the app starts (or the
// moment someone signs in) — not only once React gets round to drawing it —
// so the Dashboard opens without its placeholder on a signed-in phone.
const loadUserPanel = retryImport(() => import('./components/UserPanel').then(m => ({ default: m.UserPanel })));
let userPanelLoad: ReturnType<typeof loadUserPanel> | null = null;
// The Dashboard component itself once its code has run — drawn directly
// (no Suspense placeholder for a frame) when it is ready before the app's
// first render.
let LoadedUserPanel: Awaited<ReturnType<typeof loadUserPanel>>['default'] | null = null;
const preloadUserPanel = () => (userPanelLoad ||= loadUserPanel().then((m) => {
  LoadedUserPanel = m.default;
  return m;
}).catch((err) => {
  userPanelLoad = null; // let the next try download it again
  throw err;
}));
const UserPanel = lazy(preloadUserPanel);
// A signed-in open waits for the Dashboard's code (main.tsx) — at most
// `maxMs` — while index.html's own "Loading…" screen is up, so the phone
// goes from that straight to the Dashboard (with its saved data), not
// through the skeleton placeholder for a split second.
export function dashboardCodeReady(maxMs: number): Promise<void> {
  // Signed in after this file was loaded (main.tsx's web sign-in): start now.
  try {
    if (!userPanelLoad && localStorage.getItem('mpr_token')) void preloadUserPanel().catch(() => {});
  } catch {
    // storage unavailable
  }
  if (!userPanelLoad) return Promise.resolve();
  return Promise.race([userPanelLoad.then(() => undefined), new Promise<void>((r) => setTimeout(r, maxMs))]).catch(() => undefined);
}
try {
  if (localStorage.getItem('mpr_token')) void preloadUserPanel().catch(() => {});
} catch {
  // storage unavailable — it loads when first drawn instead
}
const AdminPanel = lazy(retryImport(() => import('./components/AdminPanel').then(m => ({ default: m.AdminPanel }))));
// The Users page's "Photo approvals" count follows decisions made in that popup
// (AdminPanel.tsx listens). Stable, so the popup doesn't reload on every render.
const announcePhotoCount = (n: number) => window.dispatchEvent(new CustomEvent('credence:photo-requests-count', { detail: n }));
// Profile photo approvals, opened straight from its alert over any page (Superadmin).
const ProfilePhotoRequestsPopup = lazy(retryImport(() => import('./components/ProfilePhotoRequestsPopup').then(m => ({ default: m.ProfilePhotoRequestsPopup }))));
// Welcome slides, once per account (WelcomeSlides.tsx) — its own small chunk.
const WelcomeSlides = lazy(retryImport(() => import('./components/WelcomeSlides')));
// Tutorials: the list and one guided tour (src/lib/tutorials.ts) — loaded when used.
const TutorialsSheet = lazy(retryImport(() => import('./components/TutorialsSheet')));
const GuidedTour = lazy(retryImport(() => import('./components/GuidedTour')));
// Chat pulls in its own Socket.IO client — lazy-loaded for the same reason
// as UserPanel/AdminPanel above, so an account that never opens Chat never
// pays for it.
const AlertsPage = lazy(retryImport(() => import('./components/AlertsPage').then(m => ({ default: m.AlertsPage }))));
// Credence Mail (Self Service, users.can_use_mail) — its own chunk.
const CredenceMail = lazy(retryImport(() => import('./components/mail/CredenceMail').then(m => ({ default: m.CredenceMail }))));
// My Duty Roster (Self Service, users.can_view_roster).
const MyRoster = lazy(retryImport(() => import('./components/MyRoster').then(m => ({ default: m.MyRoster }))));
// My OT / Team OT (Self Service, users.can_view_my_ot / users.can_approve_team_ot).
const MyOvertime = lazy(retryImport(() => import('./components/MyOvertime').then(m => ({ default: m.MyOvertime }))));
const OtApprovalPanel = lazy(retryImport(() => import('./components/OtApprovalPanel').then(m => ({ default: m.OtApprovalPanel }))));
// Break Time (Self Service, users.can_take_break).
const MyBreak = lazy(retryImport(() => import('./components/MyBreak').then(m => ({ default: m.MyBreak }))));
// PEPM Operation -> Material Receive (users.can_receive_material, MprDispatchRoutes.ts).
const MaterialReceive = lazy(retryImport(() => import('./components/MaterialReceive').then(m => ({ default: m.MaterialReceive }))));
// Documents to Sign (Self Service, users.can_sign_documents).
const MyRequisitions = lazy(retryImport(() => import('./components/MyRequisitions').then(m => ({ default: m.MyRequisitions }))));
const MySignatures = lazy(retryImport(() => import('./components/MySignatures').then(m => ({ default: m.MySignatures }))));
// My Payslip (Self Service, users.can_view_payslip).
const MyPayslips = lazy(retryImport(() => import('./components/MyPayslips').then(m => ({ default: m.MyPayslips }))));
// Self Service pages: each loads with its own code (and libraries such as
// xlsx / jspdf / leaflet / pdf.js) only when opened.
const LeaveManage = lazy(retryImport(() => import('./components/LeaveManage').then(m => ({ default: m.LeaveManage }))));
const ApproveApplications = lazy(retryImport(() => import('./components/ApproveApplications').then(m => ({ default: m.ApproveApplications }))));
const Timesheet = lazy(retryImport(() => import('./components/Timesheet').then(m => ({ default: m.Timesheet }))));
const PayrollModule = lazy(retryImport(() => import('./components/PayrollModule').then(m => ({ default: m.PayrollModule }))));
const EmployeeDirectory = lazy(retryImport(() => import('./components/EmployeeDirectory').then(m => ({ default: m.EmployeeDirectory }))));
const MyResignation = lazy(retryImport(() => import('./components/MyResignation').then(m => ({ default: m.MyResignation }))));
const AssetManagement = lazy(retryImport(() => import('./components/AssetManagement').then(m => ({ default: m.AssetManagement }))));
const MyCases = lazy(retryImport(() => import('./components/MyCases').then(m => ({ default: m.MyCases }))));
const MyTasks = lazy(retryImport(() => import('./components/MyTasks').then(m => ({ default: m.MyTasks }))));
const MyMobileSim = lazy(retryImport(() => import('./components/MyMobileSim').then(m => ({ default: m.MyMobileSim }))));
const MyLoans = lazy(retryImport(() => import('./components/MyLoans').then(m => ({ default: m.MyLoans }))));
const MyTargets = lazy(retryImport(() => import('./components/MyTargets').then(m => ({ default: m.MyTargets }))));
const MyLetters = lazy(retryImport(() => import('./components/MyLetters').then(m => ({ default: m.MyLetters }))));
const TeamAttendance = lazy(retryImport(() => import('./components/TeamAttendance').then(m => ({ default: m.TeamAttendance }))));
const VehicleManagement = lazy(retryImport(() => import('./components/VehicleManagement').then(m => ({ default: m.VehicleManagement }))));

import { AppLoader } from './components/AppLoader';
import { HrOpsPageSkeleton } from './components/HrOpsSkeleton';
import { AdminPageSkeleton, ListPageSkeleton } from './components/PageSkeletons';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { retryImport } from './lib/chunkReload';
import { configureOutbox } from './lib/chatOutbox';
import { preloadPdfCompany } from './lib/pdfStandard';
import { setReportEmailAccess } from './lib/reportEmail';
import { ModulePath } from './components/ModulePath';
import { UserDashboardSkeleton } from './components/UserDashboardSkeleton';
import { SelfPageSkeleton } from './components/SelfPageSkeleton';
import { Spinner } from './components/Spinner';
import { ThemedInfinity } from './components/ThemedInfinity';
import { ApkModal } from './components/ApkModal';
import { FloatingChatButton } from './components/FloatingChatButton';
import { AfterPaint, ChatPanelShape, LazyChatPanel as ChatPanel, usePreloadChatPanel } from './lib/chatPanelLoader';
import { FeedbackHost, canGiveFeedback } from './components/feedback/FeedbackPopup';
import { CallLayer } from './components/CallLayer';
import { GroupCallLayer } from './components/GroupCallLayer';
import { CallSetupPrompt } from './components/CallSetupCard';
import { openedOnAdminUrl, adminUrlEnabled, adminPathToTab } from './lib/adminUrl';
import { selfPathToView, selfViewToPath, canOpenSelfView } from './lib/selfUrl';
import { requestQuickAccessTab } from './lib/quickAccess';
// Its own download (with the HTML cleaner it needs), so Home's first paint
// doesn't wait for it (Speed step ka).
const NoticePopup = lazy(retryImport(() => import('./components/NoticePopup').then((m) => ({ default: m.NoticePopup }))));
import { useBackButtonClose } from './lib/useBackButtonClose';
import { useWideWeb } from './lib/useWideWeb';
import { leaveAppInCall } from './lib/callAudio';
import { closeTopmostOrReturnFalse } from './lib/backButtonStack';
import { installKeyboardScrollFix } from './lib/keyboardScrollFix';
import { installKeyboardInsetVar } from './lib/keyboardInsetVar';
import { clearScreenCache } from './lib/screenCache';
import { clearAllDrafts } from './lib/formDraft';
import { usePullToRefresh } from './lib/usePullToRefresh';
import { applyStatusIcons } from './lib/statusBarIcons';
import { apiUrl } from './lib/api';
import { reportAppInfo, startBackgroundTracking, stopBackgroundTracking } from './lib/backgroundTracking';
import { ensureLocationConsent } from './lib/locationDisclosure';
import { connectChatSocket, disconnectChatSocket } from './lib/chatSocket';
import { initPushNotifications, clearPushToken } from './lib/pushNotifications';
import { syncWebPush, disableWebPush, listenWebPushOpens } from './lib/webPush';
import { clearShareIn, setShareInEnabled, sharedWhat, startShareIn, useShareIn } from './lib/shareIn';
import { chatCoverDone, type ChatAppLaunch, listenChatAppLaunch, setChatAppIcon, setChatTaskLook } from './lib/chatApp';
import { skipBootIntro } from './lib/bootIntro';
import { WebPushPrompt } from './components/WebPushPrompt';
import { AppUpdatePrompt, OPEN_APP_UPDATE_EVENT } from './components/AppUpdatePrompt';
import { setActiveCompanyId } from './lib/company';
import { ACCOUNT_BLOCKED_EVENT, DEVICE_REVOKED_EVENT, SESSION_ENDED_EVENT, setSignedOutReason } from './lib/device';
import { refreshNotices } from './lib/noticesLive';
import { refreshAvatars } from './components/UserAvatar';
import { SESSION_CHANGED_EVENT, ChangeTempPassword } from './components/OnboardingShell';
import { isStandalone } from './components/AddToHomeScreen';
import { OPEN_TUTORIALS_EVENT, START_TOUR_EVENT, TOUR_GO_EVENT, getTutorialsState, setTutorialsState, startTour, toursFor, useTutorialsState, type Tour } from './lib/tutorials';
import { clearChatCache } from './lib/chatCache';

// Next to ChatPanel inside the same <Suspense>: its effect runs only when
// ChatPanel itself is on screen, not its loading skeleton.
function ChatCoverDone({ launch }: { launch: number }) {
  useEffect(() => {
    chatCoverDone('chat');
  }, [launch]);
  return null;
}

export default function App({ freshLogin = false }: { freshLogin?: boolean } = {}) {
  // Fixed for this mount: switching component type later would remount the Dashboard.
  const [DashboardPanel] = useState(() => LoadedUserPanel || UserPanel);
  const [token, setToken] = useState<string | null>(localStorage.getItem('mpr_token'));
  const [user, setUser] = useState<User | null>(() => {
    const saved = localStorage.getItem('mpr_user');
    return saved ? JSON.parse(saved) : null;
  });
  const [isApkModalOpen, setIsApkModalOpen] = useState(false);
  useBackButtonClose(isApkModalOpen, () => setIsApkModalOpen(false));
  // Book a Ride keeps its own title row only on a desktop browser.
  const bookRideWide = useWideWeb();

  // Navbar's web-only "Claims" header menu — see ClaimsNavRequest in types.ts.
  const [claimsNavRequest, setClaimsNavRequest] = useState<ClaimsNavRequest | null>(null);
  // Navbar's web-only "Jobs" header menu — see JobsNavRequest in types.ts.
  const [jobsNavRequest, setJobsNavRequest] = useState<JobsNavRequest | null>(null);
  // Navbar's web-only "Budget" header menu — see AdminNavRequest in types.ts.
  const [adminNavRequest, setAdminNavRequest] = useState<AdminNavRequest | null>(null);
  // GlobalSidebar's "Dashboard" item — see DashboardNavRequest in types.ts.
  const [dashboardNavRequest, setDashboardNavRequest] = useState<DashboardNavRequest | null>(null);
  // HR Operations' open tab (HROperationsPanel.tsx tells us), so the sidebar
  // highlights that tab's own item instead of always "Monthly Report".
  const [hrOpsTab, setHrOpsTab] = useState<string>(() => {
    try {
      return sessionStorage.getItem('hr_ops_tab') || 'dashboard';
    } catch {
      return 'dashboard';
    }
  });
  useEffect(() => {
    const on = (e: Event) => setHrOpsTab(String((e as CustomEvent).detail || 'dashboard'));
    window.addEventListener('credence:hr-ops-active', on);
    return () => window.removeEventListener('credence:hr-ops-active', on);
  }, []);
  // Developer Options' open part (DeveloperOptions.tsx tells us): API Service
  // (and its Access Logs) or API Client, for the sidebar highlight.
  const [devOpsTab, setDevOpsTab] = useState<string>('service');
  useEffect(() => {
    const on = (e: Event) => setDevOpsTab(String((e as CustomEvent).detail || 'service'));
    window.addEventListener('credence:dev-ops-tab-shown', on);
    return () => window.removeEventListener('credence:dev-ops-tab-shown', on);
  }, []);
  // GlobalSidebar's "Leave Application" item (and Navbar's AlertsBell) — see
  // LeaveNavRequest in types.ts.
  const [leaveNavRequest, setLeaveNavRequest] = useState<LeaveNavRequest | null>(null);
  // AdminPanel's own activeTab, reported live via onActiveTabChange (see
  // AdminPanel.tsx) — used below to tell GlobalSidebar which item is
  // actually on screen right now, so it can show a "you are here" highlight
  // instead of never marking anything as current.
  const [adminActiveTab, setAdminActiveTab] = useState<string>('dashboard');
  // UserPanel's own desktopActiveSection/mobileActiveSection, reported live
  // via onActiveSectionChange (see UserPanel.tsx) — same "you are here"
  // purpose as adminActiveTab above, just split by viewport since UserPanel
  // tracks a separate current section for each.
  const [userActiveSection, setUserActiveSection] = useState<{ desktop: string; mobile: string | null }>({
    desktop: 'dashboard',
    mobile: null
  });
  // Navbar's web-only "Self Service" header menu — takes over the main area
  // the same way the Claims/Jobs pages do (see the `main` block below),
  // instead of living inside the Admin/User panel tab structure. null means
  // neither Self Service page is showing (normal Admin/User Panel view).
  //
  // Restored from localStorage (same pattern as viewMode above) so a manual
  // reload — or the browser/WebView reloading the page on its own — lands
  // back on whichever Self Service page (Leave Application, Timesheet, etc.)
  // this account was actually looking at, instead of resetting to the
  // Admin/User Panel default every time.
  const selfServiceViewStorageKey = user ? `mpr_self_service_view_${user.id}` : null;
  const [selfServiceView, setSelfServiceView] = useState<'leaveApplication' | 'leaveManagement' | 'timesheet' | 'approveApplications' | 'payroll' | 'employeeDirectory' | 'resignation' | 'assetManagement' | 'vehicleManagement' | 'myCases' | 'myLetters' | 'teamAttendance' | 'myTasks' | 'myMobileSim' | 'myLoans' | 'myTargets' | 'credenceMail' | 'myRoster' | 'myOt' | 'teamOt' | 'myBreak' | 'mySignatures' | 'myPayslips' | 'materialReceive' | 'myRequisitions' | null>(() => {
    try {
      // A link straight to an Admin Panel page (/admin/departments) opens that page.
      if (openedOnAdminUrl()) return null;
      const saved = selfServiceViewStorageKey ? localStorage.getItem(selfServiceViewStorageKey) : null;
      // A link straight to a Self Service page (/self/my-tasks) opens that page,
      // when this account may see it.
      const fromUrl = adminUrlEnabled() ? selfPathToView(window.location.pathname) : null;
      if (fromUrl && canOpenSelfView(fromUrl, user)) return fromUrl;
      // An unknown or not-allowed /self/... address opens no Self Service page.
      if (adminUrlEnabled() && /^\/self\//i.test(window.location.pathname)) return null;
      const restorable = ['leaveManagement', 'timesheet', 'approveApplications', 'employeeDirectory', 'resignation', 'assetManagement', 'vehicleManagement', 'myCases', 'myLetters', 'teamAttendance', 'myTasks', 'myMobileSim', 'myLoans', 'myTargets'];
      if (saved === 'leaveApplication' || (saved && restorable.includes(saved))) return saved as any;
      // Payroll and the other gated pages come back only for an account that still has them.
      if (saved === 'payroll' && canOpenSelfView('payroll', user)) return 'payroll';
      if (saved === 'credenceMail' && canOpenSelfView('credenceMail', user)) return 'credenceMail';
      if (saved === 'myRoster' && canOpenSelfView('myRoster', user)) return 'myRoster';
      if (saved === 'myOt' && canOpenSelfView('myOt', user)) return 'myOt';
      if (saved === 'teamOt' && canOpenSelfView('teamOt', user)) return 'teamOt';
      if (saved === 'myBreak' && canOpenSelfView('myBreak', user)) return 'myBreak';
      if (saved === 'mySignatures' && canOpenSelfView('mySignatures', user)) return 'mySignatures';
      if (saved === 'myPayslips' && canOpenSelfView('myPayslips', user)) return 'myPayslips';
      if (saved === 'materialReceive' && canOpenSelfView('materialReceive', user)) return 'materialReceive';
      if (saved === 'myRequisitions' && canOpenSelfView('myRequisitions', user)) return 'myRequisitions';
    } catch {
      // ignore — falls through to the "no Self Service page open" default below
    }
    return null;
  });
  useEffect(() => {
    if (!selfServiceViewStorageKey) return;
    try {
      if (selfServiceView) localStorage.setItem(selfServiceViewStorageKey, selfServiceView);
      else localStorage.removeItem(selfServiceViewStorageKey);
    } catch {
      // localStorage can be unavailable in some embedded WebViews — safe to
      // ignore, it just means a reload won't be able to restore this page.
    }
  }, [selfServiceView, selfServiceViewStorageKey]);
  // Mirrors the open Self Service page in the browser address (/self/my-tasks):
  // copy / bookmark / Back / Forward. The first write replaces the entry.
  const selfUrlSynced = useRef(false);
  useEffect(() => {
    if (!user || !adminUrlEnabled()) return;
    try {
      if (selfServiceView) {
        const target = selfViewToPath(selfServiceView as any);
        if (window.location.pathname !== target) {
          if (selfUrlSynced.current) window.history.pushState(null, '', target);
          else window.history.replaceState(null, '', target);
        }
      } else if (/^\/self\//i.test(window.location.pathname)) {
        window.history.replaceState(null, '', '/');
      }
    } catch {
      // history can be unavailable in some embedded WebViews — the page still works, just no address.
    }
    selfUrlSynced.current = true;
  }, [selfServiceView, user]);
  useEffect(() => {
    if (!user || !adminUrlEnabled()) return;
    const onPop = () => {
      const view = selfPathToView(window.location.pathname);
      if (view && canOpenSelfView(view, user)) {
        setShowProfilePage(false);
        setSelfServiceView(view);
      } else {
        setSelfServiceView(null);
        // Back onto an Admin Panel address from a Self Service page.
        if (adminPathToTab(window.location.pathname) && (user.role === 'admin' || user.role === 'superadmin' || (user.module_permissions || []).length > 0)) setViewMode('admin');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);
  // ProfilePage.tsx — opened from the avatar in Navbar (desktop header) or
  // GlobalSidebar (mobile drawer's own profile header). Takes over the main
  // area the same way Self Service does, and only ever clears itself via its
  // own "Back" button.
  //
  // Restored from localStorage same as selfServiceView above, so a reload
  // while on the Profile page lands back on it instead of the Admin/User
  // Panel default.
  const showProfilePageStorageKey = user ? `mpr_show_profile_page_${user.id}` : null;
  const [showProfilePage, setShowProfilePage] = useState(() => {
    try {
      if (openedOnAdminUrl() || selfPathToView(window.location.pathname)) return false;
      return showProfilePageStorageKey ? localStorage.getItem(showProfilePageStorageKey) === '1' : false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (!showProfilePageStorageKey) return;
    try {
      if (showProfilePage) localStorage.setItem(showProfilePageStorageKey, '1');
      else localStorage.removeItem(showProfilePageStorageKey);
    } catch {
      // localStorage can be unavailable in some embedded WebViews — safe to
      // ignore, it just means a reload won't be able to restore this page.
    }
  }, [showProfilePage, showProfilePageStorageKey]);

  // ChatPanel.tsx — opened from the Navbar chat bell, takes over the main
  // area the same way ProfilePage does. Unlike showProfilePage above, this
  // isn't persisted across a reload — reopening Chat re-syncs instantly from
  // the server, so there's nothing worth restoring a stale "was open" flag for.
  const [showChat, setShowChat] = useState(false);
  // A "new profile photo" alert: only the approvals popup, the page stays (Superadmin — the API is Superadmin-only).
  const [showPhotoApprovals, setShowPhotoApprovals] = useState(false);
  useEffect(() => {
    const open = () => setShowPhotoApprovals(true);
    window.addEventListener('credence:photo-approvals-popup', open);
    return () => window.removeEventListener('credence:photo-approvals-popup', open);
  }, []);
  // Module Access -> Chat (on unless turned off for this account).
  const chatOn = chatAllowed(user);
  usePreloadChatPanel(chatOn && !!token);
  // "Credence Chat" (lib/chatApp.ts): opened from the Chat icon (Android) or
  // the app icon's "Chat" shortcut (iPhone) — Chat only: its list has no ←
  // (Back puts the app away) and ⋮ -> "Open CredenceHR" (or the CredenceHR
  // icon) goes to the full app.
  const [chatAppMode, setChatAppMode] = useState(false);
  const chatAppModeRef = useRef(false);
  chatAppModeRef.current = chatAppMode;
  const chatOnRef = useRef(chatOn);
  chatOnRef.current = chatOn;
  // Messages that were still waiting when the app was closed (a text, a picked file, a poll, a location…) go as soon as the
  // app is opened again, without having to open Chat first (lib/chatOutbox.ts).
  useEffect(() => {
    if (chatOn && token && user) configureOutbox(token, user.id, user.name);
  }, [chatOn, token, user?.id, user?.name]);
  // Docked FloatingChatButton's own popup — a New-Leave-Application-sized
  // centered modal card (see the render block near FloatingChatButton below),
  // kept fully separate from showChat above so Navbar's ChatBell (which still
  // opens Chat in a new browser tab on web, or takes over the whole screen on
  // native) is completely unaffected by this.
  const [showChatPopup, setShowChatPopup] = useState(false);
  // Set when a Chat push notification is tapped (see initPushNotifications
  // below) so ChatPanel opens straight to that conversation instead of just
  // landing on the room list. Cleared once ChatPanel has consumed it (see
  // its onInitialRoomHandled prop) so re-showing Chat later doesn't keep
  // jumping back to that same old room.
  const [pendingChatRoomId, setPendingChatRoomId] = useState<number | null>(null);

  // AlertsPage.tsx — opened from GlobalSidebar's "Alerts" item or the
  // AlertsBell dropdown's "View all" footer link. Same not-persisted-across-
  // reload reasoning as showChat above.
  const [showAlertsPage, setShowAlertsPage] = useState(false);

  // GlobalSidebar's "360 ERP" item — no page of its own; clicking it calls
  // POST /api/sso/erp360/initiate and opens the returned forward_url in a
  // new tab. `erp360Error` surfaces a failed attempt (server not configured,
  // 360 ERP rejected the request, etc.) as a small dismissible banner —
  // there's no toast system in this app yet, so this is deliberately
  // self-contained rather than introducing one for a single caller.
  const [erp360Loading, setErp360Loading] = useState(false);
  const [erp360Error, setErp360Error] = useState<string | null>(null);
  async function openErp360() {
    if (!token) return;
    setErp360Loading(true);
    setErp360Error(null);
    try {
      const res = await fetch(apiUrl('/api/sso/erp360/initiate'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not start the 360 ERP login.');
      window.open(data.forward_url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setErp360Error(err.message || 'Could not start the 360 ERP login.');
    } finally {
      setErp360Loading(false);
    }
  }

  // Bumped right after a Personal Data photo upload succeeds (see
  // ProfilePage's onPhotoUpdated below) — passed to every avatar spot
  // (Navbar, GlobalSidebar, ProfilePage itself) as a dependency so
  // useProfilePhoto.ts refetches and shows the new photo immediately,
  // instead of only after the next full page reload.
  const [photoVersion, setPhotoVersion] = useState(0);

  // Manual "pull down from the top to reload" — see usePullToRefresh.ts for
  // why this is safe to land back on the same screen (Admin tab / User Panel
  // section / in-progress MPR Entry draft are all mirrored to localStorage).
  const { pullDistance, ready, threshold, triggering, dragging } = usePullToRefresh();

  // Keeps whichever input the user is typing into scrolled above the on-screen
  // keyboard on mobile, instead of ending up hidden behind it (see
  // keyboardScrollFix.ts for why this is needed on top of the native resize
  // config in capacitor.config.ts). Attached once for the whole app.
  useEffect(() => installKeyboardScrollFix(), []);
  // Popups and sheets stop above the on-screen keyboard (keyboardInsetVar.ts).
  useEffect(() => installKeyboardInsetVar(), []);


  // Android hardware back button: closes whichever modal/drill-down is
  // currently open (see backButtonStack.ts / useBackButtonClose.ts) instead of
  // exiting the app. With nothing open — i.e. sitting at the main Admin/User
  // dashboard — the first press just shows "Press back again to exit" instead
  // of exiting immediately; a second press within 2 seconds actually exits.
  // No-ops entirely on the web build (Capacitor's native APIs simply aren't
  // there, so this whole effect silently does nothing).
  const [showExitPrompt, setShowExitPrompt] = useState(false);
  const awaitingExitConfirmRef = useRef(false);
  const exitPromptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let removeListener: (() => void) | undefined;

    (async () => {
      try {
        const [{ App: CapacitorApp }, { Capacitor }] = await Promise.all([
          import('@capacitor/app'),
          import('@capacitor/core')
        ]);
        if (!Capacitor.isNativePlatform()) return;

        const subscription = await CapacitorApp.addListener('backButton', () => {
          if (closeTopmostOrReturnFalse()) return;
          // No popup / drill-down of its own is open: a full page steps back
          // towards the dashboard before the app offers to exit.
          if (pageBackRef.current()) return;

          if (awaitingExitConfirmRef.current) {
            // A call going on isn't closed with the app.
            void leaveAppInCall().then((left) => !left && CapacitorApp.exitApp());
            return;
          }
          awaitingExitConfirmRef.current = true;
          setShowExitPrompt(true);
          if (exitPromptTimerRef.current) clearTimeout(exitPromptTimerRef.current);
          exitPromptTimerRef.current = setTimeout(() => {
            awaitingExitConfirmRef.current = false;
            setShowExitPrompt(false);
          }, 2000);
        });
        removeListener = () => subscription.remove();
      } catch {
        // @capacitor/app isn't installed/loadable (e.g. a plain web checkout
        // that hasn't run `npm install`) — nothing to wire up, safe to ignore.
      }
    })();

    return () => {
      removeListener?.();
      if (exitPromptTimerRef.current) clearTimeout(exitPromptTimerRef.current);
    };
  }, []);

  // Makes the native status bar strip (the OS clock/signal/battery row)
  // TRANSPARENT and lets the WebView draw underneath it (overlay: true),
  // instead of painting it as a solid approximate color. A solid strip
  // can only ever pick ONE stop of the header's left-to-right gradient
  // (see Navbar.tsx's `transparentHeader` / WelcomeBanner.tsx —
  // linear-gradient(90deg, #7F00FF 0%, #6300C6 50%, #47008E 100%)) which
  // always looks slightly off — light side of the gradient doesn't line
  // up with the light side of a flat color. With overlay true, the
  // header's OWN real gradient extends up under the status bar (Navbar.tsx
  // already reserves `paddingTop: env(safe-area-inset-top)` for exactly
  // this), so the join is pixel-perfect and the light side naturally
  // stays on whichever side the header's gradient itself puts it — even
  // if that gradient's direction ever changes later, nothing here needs
  // to be updated to match. No-ops entirely on the web build.
  useEffect(() => {
    (async () => {
      try {
        const [{ StatusBar }, { Capacitor }] = await Promise.all([
          import('@capacitor/status-bar'),
          import('@capacitor/core')
        ]);
        if (!Capacitor.isNativePlatform()) return;

        await StatusBar.setOverlaysWebView({ overlay: true });
        // White clock / battery on the coloured header, dark on a light page — whatever the open screen asked for.
        applyStatusIcons();
      } catch {
        // @capacitor/status-bar isn't installed/loadable (e.g. a plain web
        // checkout that hasn't run `npm install`) — nothing to wire up, safe
        // to ignore.
      }
    })();
  }, []);

  // Signed in: keep the login screen's animation on the device (downloaded
  // once, in the background), so the login screen after a sign-out shows it
  // straight away — website, phone browser, "Add to Home screen" and the app.
  useEffect(() => {
    if (!token) return;
    const t = setTimeout(() => {
      void import('./lib/authHeroAsset').then((m) => m.keepAuthHeroOnDevice()).catch(() => undefined);
    }, 8000);
    return () => clearTimeout(t);
  }, [token]);

  // First sign-in of an account: the welcome slides, once (WelcomeSlidesRoutes.ts
  // decides — a Superadmin can switch them off or show them again to everyone).
  const [showWelcome, setShowWelcome] = useState(false);
  useEffect(() => {
    setShowWelcome(false);
    if (!token || !user?.id || user.is_onboarding) return;
    let alive = true;
    const t = setTimeout(() => {
      fetch(apiUrl('/api/welcome-slides/status'), { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && d?.show && setShowWelcome(true))
        .catch(() => undefined);
    }, 600);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [token, user?.id, user?.is_onboarding]);
  const finishWelcome = (showAround?: boolean) => {
    setShowWelcome(false);
    if (token) void fetch(apiUrl('/api/welcome-slides/seen'), { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
    if (showAround) startTour('dashboard');
  };

  // Tutorials (src/lib/tutorials.ts): switched on for this account, which
  // ones it finished (WelcomeSlidesRoutes.ts). The list (Menu / More ->
  // Tutorials) and the tours themselves only while switched on.
  const tutorials = useTutorialsState().enabled;
  useEffect(() => {
    setTutorialsState({ enabled: false, done: [] });
    if (!token || !user?.id || user.is_onboarding) return;
    let alive = true;
    fetch(apiUrl('/api/tutorials'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => alive && d && setTutorialsState({ enabled: !!d.enabled, done: Array.isArray(d.done) ? d.done : [] }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [token, user?.id, user?.is_onboarding]);
  const [tutorialsOpen, setTutorialsOpen] = useState(false);
  const [activeTour, setActiveTour] = useState<Tour | null>(null);
  useEffect(() => {
    const onOpen = () => getTutorialsState().enabled && setTutorialsOpen(true);
    const onStart = (e: Event) => {
      const tour = toursFor(user).find((t) => t.id === (e as CustomEvent).detail);
      if (!tour || !getTutorialsState().enabled) return;
      window.dispatchEvent(new Event(TOUR_GO_EVENT));
      setTutorialsOpen(false);
      setActiveTour(tour);
    };
    window.addEventListener(OPEN_TUTORIALS_EVENT, onOpen);
    window.addEventListener(START_TOUR_EVENT, onStart);
    return () => {
      window.removeEventListener(OPEN_TUTORIALS_EVENT, onOpen);
      window.removeEventListener(START_TOUR_EVENT, onStart);
    };
  }, [user]);
  useEffect(() => {
    if (!tutorials) {
      setTutorialsOpen(false);
      setActiveTour(null);
    }
  }, [tutorials]);
  const closeTour = (finished: boolean) => {
    const t = activeTour;
    setActiveTour(null);
    if (!finished || !t || !token) return;
    setTutorialsState({ done: Array.from(new Set([...getTutorialsState().done, t.id])) });
    void fetch(apiUrl('/api/tutorials/done'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: t.id })
    }).catch(() => undefined);
  };

  // Signed in on main.tsx's light sign-in screen: land on the Dashboard, the
  // same as handleLoginSuccess below (before the first paint).
  useLayoutEffect(() => {
    if (!freshLogin) return;
    setViewMode('user');
    setSelfServiceView(null);
    setShowProfilePage(false);
    setShowChat(false);
    setShowAlertsPage(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoginSuccess = (newToken: string, newUser: User) => {
    // Nothing saved from an earlier sign-in on this device is shown.
    clearScreenCache();
    void preloadUserPanel().catch(() => {});
    localStorage.setItem('mpr_token', newToken);
    localStorage.setItem('mpr_user', JSON.stringify(newUser));
    // A new joiner's temporary login opens only My Onboarding (main.tsx).
    if (newUser.is_onboarding) {
      window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
      return;
    }
    setToken(newToken);
    setUser(newUser);
    // Every fresh login lands on the User Panel dashboard — regardless of
    // role, and regardless of which panel this account was last looking at
    // on this device. Admin Panel (for whoever has it — see hasAdminPanel
    // below) is now reached from there via the header, not the default
    // landing screen. Also clear any persisted Self Service / Profile page
    // (see the lazy initializers above) so a fresh login doesn't jump
    // straight back into whichever page was on screen at the last reload.
    setViewMode('user');
    setSelfServiceView(null);
    setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
  };

  // True once the server has said this sign-in is over — then there is
  // nothing left to log out of.
  const sessionEndedRef = useRef(false);
  const handleLogout = () => {
    // The sign-in ends on the server too, so a copy of the token is useless.
    if (token && !sessionEndedRef.current) {
      void fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, keepalive: true }).catch(() => {});
    }
    const sessionWasOver = sessionEndedRef.current;
    sessionEndedRef.current = false;
    // Also drop this account's remembered mobile/desktop User Panel section
    // (see UserPanel.tsx) — otherwise the next login on this device restores
    // whichever section (e.g. Claims) was on screen when this account last
    // logged out, instead of landing on the Dashboard as intended above.
    // Same for the Self Service / Profile page persisted just above.
    if (user) {
      localStorage.removeItem(`mpr_user_section_${user.id}`);
      localStorage.removeItem(`mpr_user_desktop_section_${user.id}`);
      localStorage.removeItem(`mpr_self_service_view_${user.id}`);
      localStorage.removeItem(`mpr_show_profile_page_${user.id}`);
      // The chat list kept on this device and the chats kept in memory (lib/chatCache.ts).
      clearChatCache(user.id);
    }
    // The in-memory nav requests / open page outlive the logout too — without
    // clearing them the next account to log in on this device was dropped
    // onto whatever page the previous one last opened (e.g. Leave Application).
    setClaimsNavRequest(null);
    setJobsNavRequest(null);
    setAdminNavRequest(null);
    setDashboardNavRequest(null);
    setLeaveNavRequest(null);
    setSelfServiceView(null);
    setShowProfilePage(false);
    setShowChat(false);
    setShowAlertsPage(false);
    setChatAppIcon(false);
    setShareInEnabled(false);
    // Signed out by hand: what was shared goes too. A sign-in that ran out keeps it.
    if (!sessionWasOver) clearShareIn();
    if (token) clearPushToken(token);
    // This browser stops getting the signed-out account's desktop notifications.
    void disableWebPush(token);
    localStorage.removeItem('mpr_token');
    localStorage.removeItem('mpr_user');
    // The Dashboard's saved copy of this account's data (screenCache.ts),
    // and any unsent form drafts (formDraft.ts).
    clearScreenCache();
    clearAllDrafts();
    // Where this person was last located (the Check In/Out map opens there).
    try {
      localStorage.removeItem('credence_last_fix');
    } catch {
      // storage unavailable
    }
    refreshAvatars();
    setActiveCompanyId(null);
    setToken(null);
    setUser(null);
    stopBackgroundTracking();
    disconnectChatSocket();
  };

  // The Superadmin removed this phone from the account (Device Access), or
  // the account was blocked: sign out and say why on the sign-in screen.
  useEffect(() => {
    if (!token) return;
    const onRevoked = () => {
      setSignedOutReason('This phone was removed from your account by your Superadmin. Sign in again to ask for access.');
      handleLogout();
    };
    const onBlocked = (e: Event) => {
      setSignedOutReason(
        (e as CustomEvent).detail === 'removed'
          ? 'This account no longer exists. Sign in again.'
          : 'This account has been blocked. Contact HR.'
      );
      handleLogout();
    };
    // The sign-in itself ended (SessionSecurity.ts).
    const onEnded = (e: Event) => {
      if (sessionEndedRef.current) return;
      sessionEndedRef.current = true;
      const why = (e as CustomEvent).detail;
      setSignedOutReason(
        why === 'idle'
          ? 'You were signed out because the session was not used for a while. Sign in again.'
          : why === 'signed_out'
            ? 'This sign-in was ended. Sign in again.'
            : why === 'password'
              ? 'The password of this account was changed. Sign in again with the new password.'
              : why === 'app_off'
                ? 'The mobile app was turned off for your account. Use the website, or ask HR to turn it on.'
                : 'Your session has expired. Sign in again.'
      );
      handleLogout();
    };
    window.addEventListener(DEVICE_REVOKED_EVENT, onRevoked);
    window.addEventListener(ACCOUNT_BLOCKED_EVENT, onBlocked);
    window.addEventListener(SESSION_ENDED_EVENT, onEnded);
    return () => {
      window.removeEventListener(DEVICE_REVOKED_EVENT, onRevoked);
      window.removeEventListener(ACCOUNT_BLOCKED_EVENT, onBlocked);
      window.removeEventListener(SESSION_ENDED_EVENT, onEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user]);

  // Website only: signs out after the Superadmin's "idle minutes" with no
  // mouse, keyboard or touch in any tab of this site (the alerts poll keeps
  // the server side alive while a tab is open, so the page watches this
  // itself). The app is left to the server — it runs in the background.
  useEffect(() => {
    if (!token || Capacitor.isNativePlatform()) return;
    const KEY = 'credence_last_activity';
    let idleMs = 0;
    let lastWrite = 0;
    const mark = () => {
      const now = Date.now();
      if (now - lastWrite < 15000) return;
      lastWrite = now;
      try {
        localStorage.setItem(KEY, String(now));
      } catch {}
    };
    const last = () => {
      try {
        return Number(localStorage.getItem(KEY)) || lastWrite;
      } catch {
        return lastWrite;
      }
    };
    const check = () => {
      if (idleMs > 0 && Date.now() - last() > idleMs) {
        const idleMinutes = Math.round(idleMs / 60000);
        idleMs = 0;
        setSignedOutReason(`You were signed out after ${idleMinutes} minutes without activity. Sign in again.`);
        handleLogout();
      }
    };
    lastWrite = 0;
    mark();
    fetch('/api/session-policy', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        idleMs = Math.max(0, Number(d?.idle_minutes) || 0) * 60000;
      })
      .catch(() => {});
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, mark, { passive: true, capture: true }));
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    const t = setInterval(check, 30000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, mark, { capture: true } as any));
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(t);
    };
  }, [token]);

  // Which Android app this phone has (Users -> App updates); again when the
  // app comes back to the front, in case the first try had no internet.
  useEffect(() => {
    if (!token) return;
    void reportAppInfo(token);
    const again = () => document.visibilityState === 'visible' && void reportAppInfo(token);
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [token]);

  // Employee Tracking (Admin Panel -> Employee Tracking): starts/stops the
  // APK's background location watcher whenever can_use_tracking changes for
  // the signed-in account — granted right after login, or picked up next
  // time the app opens via the /api/auth/me refresh above. No-ops entirely
  // on the web build. Deliberately NOT tied to which panel (User/Admin) is
  // on screen — an Admin/Superadmin who is also out in the field should
  // still report location while looking at their Admin Panel.
  // In the Android app the background-location disclosure comes first
  // (locationDisclosure.tsx); after "Not now" startBackgroundTracking only
  // remembers the account, so the tracking notice's Set up Now can start it.
  useEffect(() => {
    if (token && user?.can_use_tracking) {
      let cancelled = false;
      void ensureLocationConsent().then(() => {
        if (!cancelled) void startBackgroundTracking(token);
      });
      return () => {
        cancelled = true;
      };
    } else {
      stopBackgroundTracking();
    }
  }, [token, user?.can_use_tracking]);

  // Chat (Direct/Group/Community messaging) — connects the one shared
  // Socket.IO connection for the whole session (see chatSocket.ts) as soon
  // as an account is signed in, every account, no permission gate (this is
  // internal org-wide messaging, same visibility as Employee Directory).
  // ChatPanel.tsx and the Navbar chat bell both reuse this same connection
  // rather than opening their own.
  useEffect(() => {
    if (token) connectChatSocket(token);
  }, [token]);

  // "Chat" on a person's card (Employee Directory): open Chat straight to
  // that direct conversation, the same way a tapped chat notification does.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const roomId = Number((e as CustomEvent).detail?.roomId);
      if (!roomId || !chatOn) return;
      setSelfServiceView(null);
      setShowProfilePage(false);
      setShowAlertsPage(false);
      setPendingChatRoomId(roomId);
      setShowChat(true);
    };
    window.addEventListener('credence:open-chat-room', onOpen);
    return () => window.removeEventListener('credence:open-chat-room', onOpen);
  }, [chatOn]);

  // The Android "Credence Chat" icon is there only for an account that may use Chat.
  useEffect(() => {
    if (token) setChatAppIcon(chatOn);
  }, [token, chatOn]);
  // "Credence Chat" in the phone's Share list: only with Chat: share from phone.
  const shareInOn = chatOn && (user?.role === 'superadmin' || !!user?.can_share_to_chat);
  useEffect(() => {
    if (token) setShareInEnabled(shareInOn);
  }, [token, shareInOn]);
  useEffect(() => startShareIn(), []);
  // Each icon tap: when its screen is on, the app's cover goes (chatCoverDone;
  // for Chat from inside <Suspense>, once ChatPanel's code is there too).
  const [iconLaunch, setIconLaunch] = useState<{ mode: ChatAppLaunch; n: number } | null>(null);
  useEffect(() => {
    if (iconLaunch?.mode === 'hr') chatCoverDone('hr');
  }, [iconLaunch]);
  useEffect(() => {
    if (!token) chatCoverDone('chat'); // signed out: the sign-in page
  }, [token]);
  useEffect(() => {
    if (!token) return;
    return listenChatAppLaunch((mode) => {
      if (mode === 'chat' && !chatOnRef.current) {
        chatCoverDone('chat');
        return;
      }
      setIconLaunch((p) => ({ mode, n: (p?.n || 0) + 1 }));
      if (mode === 'chat') {
        skipBootIntro();
        setSelfServiceView(null);
        setShowProfilePage(false);
        setShowAlertsPage(false);
        setShowChatPopup(false);
        // The ref at once, so a quick second icon tap reads the new mode.
        chatAppModeRef.current = true;
        setChatAppMode(true);
        setShowChat(true);
      } else if (chatAppModeRef.current) {
        // The CredenceHR icon: the full app again.
        chatAppModeRef.current = false;
        setChatAppMode(false);
        setShowChat(false);
      }
    });
  }, [token]);
  // Something was shared from another app (lib/shareIn.ts): Chat opens and asks
  // who it is for (chat/ShareToChat.tsx). Signed out, it waits for the sign-in.
  const sharedIn = useShareIn();
  useEffect(() => {
    if (!token || !user || user.is_onboarding || !sharedIn?.id) return;
    if (!shareInOn) {
      clearShareIn();
      return;
    }
    skipBootIntro();
    setSelfServiceView(null);
    setShowProfilePage(false);
    setShowAlertsPage(false);
    setShowChatPopup(false);
    chatAppModeRef.current = true;
    setChatAppMode(true);
    setShowChat(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user?.id, sharedIn?.id, shareInOn]);
  // Recent apps: "Credence Chat" + Chat icon while only Chat is open.
  useEffect(() => {
    setChatTaskLook(chatAppMode);
  }, [chatAppMode]);
  // Chat closed some other way (its profile button, an Alerts tap…): the full app.
  useEffect(() => {
    if (!showChat) setChatAppMode(false);
  }, [showChat]);

  // "Add your profile photo" (EmployeePhotos.ts): the Profile page, open on its photo.
  const openProfilePhoto = () => {
    try {
      sessionStorage.setItem('profile_open', 'photo');
    } catch {
      // storage unavailable — the event below still opens it
    }
    setSelfServiceView(null);
    setShowChat(false);
    setShowAlertsPage(false);
    setShowProfilePage(true);
    setTimeout(() => window.dispatchEvent(new CustomEvent('credence:profile-open', { detail: 'photo' })), 0);
  };
  useEffect(() => {
    window.addEventListener('credence:open-profile-photo', openProfilePhoto);
    return () => window.removeEventListener('credence:open-profile-photo', openProfilePhoto);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A meeting notification (MeetingCalendar.ts): Chat, on its Calendar, at that meeting or month.
  const openMeetingCalendar = (relatedType?: string | null, relatedId?: string | number | null) => {
    const n = Number(relatedId) || 0;
    const target = relatedType === 'calendar_month' && n > 200000 ? { month: `${Math.floor(n / 100)}-${String(n % 100).padStart(2, '0')}` } : { meetingId: n };
    try {
      sessionStorage.setItem('chat_calendar_open', JSON.stringify(target));
    } catch {
      // storage unavailable — Chat still opens
    }
    setSelfServiceView(null);
    setShowProfilePage(false);
    setShowAlertsPage(false);
    setShowChat(true);
    setTimeout(() => window.dispatchEvent(new CustomEvent('credence:chat-calendar')), 0);
  };
  useEffect(() => {
    const on = (e: Event) => openMeetingCalendar((e as CustomEvent).detail?.relatedType, (e as CustomEvent).detail?.relatedId);
    window.addEventListener('credence:open-meeting-calendar', on);
    return () => window.removeEventListener('credence:open-meeting-calendar', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // New project photos, a reply or "photos needed" (SitePhotoRoutes.ts): Chat, on Project Photos.
  const openSitePhotos = (projectId?: string | number | null) => {
    try {
      sessionStorage.setItem('chat_site_photos_open', String(Number(projectId) || 0));
    } catch {
      // storage unavailable — Chat still opens
    }
    setSelfServiceView(null);
    setShowProfilePage(false);
    setShowAlertsPage(false);
    setShowChat(true);
    setTimeout(() => window.dispatchEvent(new CustomEvent('credence:chat-site-photos')), 0);
  };
  useEffect(() => {
    const on = (e: Event) => openSitePhotos((e as CustomEvent).detail?.projectId);
    window.addEventListener('credence:open-site-photos', on);
    return () => window.removeEventListener('credence:open-site-photos', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Push notifications — registers this device's FCM token (no-op on web /
  // without Firebase configured, see pushNotifications.ts). Tapping a Chat
  // push while the app was backgrounded/closed jumps straight into that
  // conversation via pendingChatRoomId, consumed by ChatPanel below. Tapping
  // an Alerts push (any other alert type — leave decisions, conveyance
  // claims, ...) opens the Alerts page instead, same as GlobalSidebar's own
  // "Alerts" item.
  // Desktop notifications on the website (webPush.ts): tie this browser to
  // the account if it already allowed them, and open the chat / Alerts a
  // clicked notification is about — same as tapping an app push.
  useEffect(() => {
    if (!token) return;
    void syncWebPush(token);
    return listenWebPushOpens((d) => {
      setSelfServiceView(null);
      setShowProfilePage(false);
      // A Notice: back to the dashboard, where its popup shows.
      if (d.type === 'notice') {
        setShowAlertsPage(false);
        setShowChat(false);
        refreshNotices();
        return;
      }
      if (d.relatedType === 'profile_photo_reminder') {
        setShowChat(false);
        openProfilePhoto();
        return;
      }
      if (d.type === 'site_photos') return openSitePhotos(d.relatedId);
      if (d.type === 'meeting_calendar') return openMeetingCalendar(d.relatedType, d.relatedId);
      if (d.roomId && Number(d.roomId)) {
        setShowAlertsPage(false);
        setPendingChatRoomId(Number(d.roomId));
        setShowChat(true);
      } else if (d.type === 'chat') {
        // "While you were away" (public/sw.js): several chats, so the list.
        setShowAlertsPage(false);
        setShowChat(true);
      } else {
        setShowChat(false);
        setShowAlertsPage(true);
      }
    });
  }, [token]);

  useEffect(() => {
    if (token) {
      initPushNotifications(token, {
        onChatTap: (roomId) => {
          // Opened by a chat notification: only the logo, no open animation.
          skipBootIntro();
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowAlertsPage(false);
          setPendingChatRoomId(roomId);
          setShowChat(true);
          // From closed the app holds its Chat cover until the chat is on.
          if (chatOnRef.current) setIconLaunch((p) => ({ mode: 'chat', n: (p?.n || 0) + 1 }));
          else chatCoverDone('chat');
        },
        onAlertTap: (a) => {
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          // A Notice: back to the dashboard, where its popup shows.
          if (a.type === 'notice') {
            setShowAlertsPage(false);
            refreshNotices();
            return;
          }
          // "Add your profile photo": straight to where it is added.
          if (a.relatedType === 'profile_photo_reminder') return openProfilePhoto();
          // "Update the CredenceHR app": the update popup itself, even after "Later".
          if (a.relatedType === 'app_update') {
            setShowAlertsPage(false);
            setTimeout(() => window.dispatchEvent(new CustomEvent(OPEN_APP_UPDATE_EVENT)), 800);
            return;
          }
          if (a.type === 'site_photos') return openSitePhotos(a.relatedId);
          if (a.type === 'meeting_calendar') return openMeetingCalendar(a.relatedType, a.relatedId);
          setShowAlertsPage(true);
        }
      });
    }
  }, [token]);

  // Which panel the account is currently looking at. Every account now lands
  // on the User Panel dashboard by default after logging in (see
  // handleLoginSuccess above) — Admin Panel access for whoever has one (see
  // hasAdminPanel below: Admin/Superadmin always, or a plain User granted one
  // or more Admin Panel modules) is reached from there via the header's
  // mobile menu / desktop Budget-Manage-Workforce-Jobs-Claims links, instead
  // of being the screen everyone starts on.
  //
  // Restored from localStorage (see the save effect just below) so a manual
  // "pull down to reload" — or a forced background reload — lands back on
  // whichever panel (Admin/User) this account was actually looking at mid-
  // session, instead of resetting to the User Panel dashboard every time.
  const [viewMode, setViewMode] = useState<'admin' | 'user'>(() => {
    try {
      // Opened on /admin/<page>: straight into the Admin Panel (AdminPanel still
      // checks the account may open that page).
      if (user && openedOnAdminUrl() && (user.role === 'admin' || user.role === 'superadmin' || (user.module_permissions || []).length > 0)) return 'admin';
      const saved = user ? localStorage.getItem(`mpr_view_mode_${user.id}`) : null;
      if (saved === 'admin' || saved === 'user') return saved;
    } catch {
      // ignore — falls through to the User Panel default below
    }
    return 'user';
  });
  // Whether this account has an Admin Panel at all — a plain Superadmin/Admin
  // always does; a plain User only does once the Superadmin has granted them
  // at least one Admin Panel module (module_permissions). Same test Navbar.tsx
  // uses for its own "Budget" menu (hasAdminPanel there).
  const hasAdminPanel = !!user && (user.role === 'admin' || user.role === 'superadmin' ||
    (user.role === 'user' && (user.module_permissions || []).length > 0));
  // Every Admin/Superadmin can now switch into the User Panel — previously
  // gated behind a Superadmin-granted can_access_user_panel toggle, but since
  // the User Panel dashboard is everyone's default landing screen now, that
  // toggle no longer has anything left to gate here.
  const canSwitchToUserPanel = user?.role === 'admin' || user?.role === 'superadmin';
  const canSwitchToAdminPanel = user?.role === 'user' && (user.module_permissions || []).length > 0;
  const canSwitchPanels = canSwitchToUserPanel || canSwitchToAdminPanel;

  useEffect(() => {
    if (!user) return;
    try {
      localStorage.setItem(`mpr_view_mode_${user.id}`, viewMode);
    } catch {
      // localStorage can be unavailable in some embedded WebViews — safe to
      // ignore, it just means a reload won't be able to restore this.
    }
  }, [viewMode, user]);

  // Drives the single GlobalSidebar drawer — mobile-only (see Navbar.tsx's
  // `md:hidden` hamburger and GlobalSidebar.tsx). Desktop keeps using the
  // Navbar's own dropdown menus/switcher instead, untouched, so this state
  // never opens anything on md-and-up screens.
  const [globalSidebarOpen, setGlobalSidebarOpen] = useState(false);
  // The phone's Back closes the open menu first (it used to step the page
  // back, or on the Dashboard count towards leaving the app, with the menu
  // still open).
  useBackButtonClose(globalSidebarOpen, () => setGlobalSidebarOpen(false));
  // True only while an account with an Admin Panel (hasAdminPanel) has
  // actively switched viewMode to 'admin' — no more hardcoded "Superadmin
  // always sees Admin Panel" case, since Superadmin now starts on the User
  // Panel dashboard like everyone else and switches in the same way.
  const isAdminView = hasAdminPanel && viewMode === 'admin';

  // The phone's Back on a full page (see the backButton listener above):
  // Chat / Alerts / Profile / a Self Service page close back to where they
  // were opened from; an Admin Panel page goes to the Admin dashboard, and
  // that to the User dashboard. Returns false on the User dashboard, where
  // the app then offers to exit. A page's own popups, and Book a Ride
  // (VehicleManagement keeps its own steps), are handled first by the
  // back-button stack.
  const adminTabRef = useRef(adminActiveTab);
  adminTabRef.current = adminActiveTab;
  const pageBackRef = useRef<() => boolean>(() => false);
  pageBackRef.current = () => {
    if (showChat && chatAppMode) {
      // Chat only ("Credence Chat"): Back on the chat list puts the app away, like any chat app.
      void leaveAppInCall()
        .then(async (left) => {
          if (!left) await (await import('@capacitor/app')).App.minimizeApp();
        })
        .catch(() => {});
      return true;
    }
    if (showChat) {
      setShowChat(false);
      return true;
    }
    if (showAlertsPage) {
      setShowAlertsPage(false);
      return true;
    }
    if (showProfilePage) {
      setShowProfilePage(false);
      return true;
    }
    if (selfServiceView) {
      setSelfServiceView(null);
      return true;
    }
    if (isAdminView) {
      if (adminTabRef.current !== 'dashboard') {
        setAdminNavRequest({ target: 'dashboard', ts: Date.now() });
        // An account without the Admin dashboard stays on its page — then
        // Back goes to the User dashboard instead.
        setTimeout(() => {
          if (adminTabRef.current !== 'dashboard') {
            setViewMode('user');
            setDashboardNavRequest({ ts: Date.now() });
          }
        }, 150);
      } else {
        setViewMode('user');
        setDashboardNavRequest({ ts: Date.now() });
      }
      return true;
    }
    return false;
  };
  // An /admin/... address with no Admin Panel showing (no access, or the User
  // Panel is open) has nothing to point at — back to /.
  useEffect(() => {
    if (!user || isAdminView || !adminUrlEnabled()) return;
    try {
      if (adminPathToTab(window.location.pathname)) window.history.replaceState(null, '', '/');
    } catch {
      // ignore
    }
  }, [user, isAdminView]);

  // Refresh the logged-in user's own record (role, and the Admin-toggleable
  // can_edit_delivery_date / can_job_edit feature permissions) once per app open.
  // These can change server-side at any time via the Admin Panel, and the cached
  // copy in localStorage is only ever as fresh as the last login — without this,
  // an Admin turning Job Edit on/off for a user wouldn't take effect until that
  // user logged out and back in.
  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const res = await fetch(apiUrl('/api/auth/me'), { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return;
        const fresh = await res.json();
        setUser((prev) => {
          if (!prev) return prev;
          const merged = { ...prev, ...fresh };
          localStorage.setItem('mpr_user', JSON.stringify(merged));
          return merged;
        });
      } catch {
        // Offline or server unreachable — keep using the cached user from login.
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Small floating indicator shown while the user is mid-pull, so there's
  // clear feedback that a swipe-down-from-the-top does something on
  // purpose. Below the threshold it's a plain rotating-icon pill with a
  // "Pull down to reload" hint; once it crosses the threshold the pill
  // drops its text and swells into the app's own loader animation instead
  // — the loader itself communicates "let go, it's ready" without needing
  // a "Release to reload" label. `dragging` gates the transform transition
  // so it only eases in for the snap-back-to-0 moment (finger lifted
  // early), never while the finger is actively dragging the pill around.
  const pullToRefreshIndicator = pullDistance > 0 && !triggering && (
    <div
      className="fixed top-0 left-1/2 z-[110] pointer-events-none transition-opacity"
      style={{
        transform: `translate(-50%, ${Math.max(pullDistance - 36, -36)}px)`,
        opacity: Math.min(pullDistance / threshold, 1),
        transition: dragging ? 'opacity 150ms ease-out' : 'transform 220ms ease-out, opacity 150ms ease-out'
      }}
    >
      {ready ? (
        <div className="p-1.5 rounded-full bg-white shadow-lg">
          <Spinner size={26} />
        </div>
      ) : (
        <div className="flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-white shadow-lg bg-slate-700">
          <RefreshCw
            className="w-3.5 h-3.5"
            style={{ transform: `rotate(${Math.min(pullDistance * 3, 360)}deg)` }}
          />
          Pull down to reload
        </div>
      )}
    </div>
  );

  // Fullscreen hand-off shown for the brief window between "finger
  // released, reload committed" and the actual window.location.reload() —
  // fades in the same app-wide AppLoader used for in-app loading states
  // instead of letting the page just freeze/flash white the instant the
  // reload fires, so the manual-reload gesture ends the same smooth way
  // every other loading state in the app does.
  const pullToRefreshFullscreenLoader = triggering && (
    // The app behind it blurred and veiled in the theme's own background, the
    // Infinity loader (painted in the theme colour) in the middle.
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center"
      role="progressbar"
      aria-label="Reloading CredenceHR"
      style={{
        background: 'color-mix(in srgb, var(--g-bg, #f1f5f9) 80%, transparent)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        animation: 'pullToRefreshFadeIn 220ms ease-out both'
      }}
    >
      <ThemedInfinity size={115} />
      <style>{`
        @keyframes pullToRefreshFadeIn {
          0% { opacity: 0; }
          100% { opacity: 1; }
        }
      `}</style>
    </div>
  );

  // "Back to previous server" — global, ALWAYS present in the APK (not just
  // on the Sign In screen) after using GlobalSidebar's "Set Server" switcher,
  // so it's reachable even after signing in and moving around the new
  // server's app, not just in the one moment right after switching. Only
  // shown when window.history genuinely has a previous server's page to go
  // back to (see AuthScreen.tsx's original version of this same check) —
  // window.history.back() itself still works fine even though the hardware
  // back button is intercepted for the exit-app-confirmation flow above.
  //
  // Temporarily disabled (hardcoded false below) along with GlobalSidebar's
  // SERVER_SWITCHER_ENABLED flag — "Set Server" isn't being worked on right
  // now, so this popup (shown on both the Sign In screen and the Dashboard)
  // is hidden too until it's picked back up.
  const backToServerBadge = false && Capacitor.isNativePlatform() && typeof window !== 'undefined' && window.history.length > 1 && (
    <div
      className="fixed left-1/2 -translate-x-1/2 z-[90] flex items-center gap-2.5 pl-3.5 pr-2 py-2 rounded-full shadow-lg"
      style={{
        top: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 10px)',
        background: 'var(--g-surface)',
        border: '1px solid var(--g-border)'
      }}
    >
      <span className="text-xs font-medium whitespace-nowrap" style={{ color: 'var(--g-text)' }}>
        Switched server
      </span>
      <button
        type="button"
        onClick={() => window.history.back()}
        className="flex items-center gap-1 pl-2.5 pr-3 py-1.5 rounded-full text-xs font-semibold text-white whitespace-nowrap"
        style={{ background: 'var(--g-accent)' }}
      >
        <ArrowLeft className="w-3 h-3" />
        Back
      </button>
    </div>
  );

  // The company's name, address and logo for every report PDF's header
  // (lib/pdfStandard.ts), loaded once after sign-in.
  useEffect(() => {
    if (token) preloadPdfCompany(token);
  }, [token]);
  // Who may use "Email" next to a report's PDF button (lib/reportEmail.tsx).
  useEffect(() => {
    setReportEmailAccess(user, token);
  }, [user, token]);

  // Download the Admin Panel's code in the background once an account that
  // can open it is signed in, so opening it later doesn't wait on it.
  useEffect(() => {
    if (!user) return;
    const canAdmin = user.role === 'admin' || user.role === 'superadmin' || (user.module_permissions || []).length > 0;
    if (!canAdmin) return;
    // Not in the phone app: there Home is what opens, and fetching and
    // reading the whole Admin Panel right after made the phone slow for a
    // few seconds. It downloads when the Admin Panel is opened instead.
    if (Capacitor.isNativePlatform()) return;
    const idle = (window as any).requestIdleCallback || ((cb: () => void) => setTimeout(cb, 1500));
    const id = idle(() => {
      import('./components/AdminPanel').catch(() => {});
    });
    return () => ((window as any).cancelIdleCallback ? (window as any).cancelIdleCallback(id) : clearTimeout(id));
  }, [user]);

  // Opens an Admin Panel module from places that don't get
  // onGoToAdminModule as a prop (the header's alerts bell — e.g. an HR
  // Operations alert). Same state changes as sidebarNavProps.onGoToAdminModule.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const target = (e as CustomEvent).detail;
      if (!target) return;
      setSelfServiceView(null);
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      setViewMode('admin');
      setAdminNavRequest({ target, ts: Date.now() });
    };
    window.addEventListener('credence:open-admin-module', onOpen);
    return () => window.removeEventListener('credence:open-admin-module', onOpen);
  }, []);
  // An E-Signature alert: waiting for this account's signature -> Documents
  // to Sign; signed / declined -> Document Vault for whoever has it, else
  // Documents to Sign.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const title = String((e as CustomEvent).detail?.title || '');
      const hasVault = !!user && (user.role === 'superadmin' || (user.module_permissions || []).includes('document_vault'));
      const hasSelf = canOpenSelfView('mySignatures', user);
      if (!/waiting for your signature/i.test(title) && hasVault) {
        window.dispatchEvent(new CustomEvent('credence:open-admin-module', { detail: 'document_vault' }));
      } else if (hasSelf) {
        setShowProfilePage(false);
        setShowChat(false);
        setShowAlertsPage(false);
        setSelfServiceView('mySignatures');
      }
    };
    window.addEventListener('credence:open-esign', onOpen);
    return () => window.removeEventListener('credence:open-esign', onOpen);
  }, [user]);
  // Same, for a Self Service page (e.g. a Site Attendance alert or the
  // mobile Team Attendance tile -> Team Attendance).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const target = (e as CustomEvent).detail;
      // Credence Mail only for an account that has it (a mail alert).
      if (target !== 'teamAttendance' && !((target === 'timesheet' || target === 'credenceMail' || target === 'myRoster' || target === 'myOt' || target === 'teamOt' || target === 'myBreak' || target === 'mySignatures' || target === 'myPayslips' || target === 'materialReceive' || target === 'myRequisitions') && canOpenSelfView(target, user))) return;
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      setSelfServiceView(target);
    };
    window.addEventListener('credence:open-self-service', onOpen);
    return () => window.removeEventListener('credence:open-self-service', onOpen);
  }, [user]);
  // A tutorial starting: back to the user Dashboard (UserPanel.tsx then
  // opens the tour's own section — TOUR_SECTION_EVENT).
  useEffect(() => {
    const onGo = () => {
      setSelfServiceView(null);
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      setViewMode('user');
    };
    window.addEventListener(TOUR_GO_EVENT, onGo);
    return () => window.removeEventListener(TOUR_GO_EVENT, onGo);
  }, []);
  // A task alert (TaskRoutes.ts): one about work given to this account opens
  // My Tasks; anything else (a request to HR, a task they gave) opens Task
  // Management for HR. The page then opens the task itself.
  useEffect(() => {
    const onOpen = (e: Event) => {
      if (!user) return;
      const title = String((e as CustomEvent).detail?.title || '');
      const isHr = user.role === 'superadmin' || (user.module_permissions || []).includes('task_management');
      const hasMyTasks = user.role === 'superadmin' || !!user.can_view_tasks || isHr;
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      const forMe = ['New task for you', 'Task assigned to you', 'Task due today'].includes(title);
      if (isHr && (!forMe || !user.can_view_tasks)) {
        setSelfServiceView(null);
        window.dispatchEvent(new CustomEvent('credence:open-admin-module', { detail: 'task_management' }));
      } else if (hasMyTasks) {
        setSelfServiceView('myTasks');
      }
    };
    window.addEventListener('credence:open-task', onOpen);
    return () => window.removeEventListener('credence:open-task', onOpen);
  }, [user]);
  // A target alert (TargetRoutes.ts) opens My Targets with that target open
  // (the page reads it from sessionStorage); someone with only Target Reports
  // gets the report.
  useEffect(() => {
    const onOpen = () => {
      if (!user) return;
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      if (user.role === 'superadmin' || !!user.can_view_targets) {
        setSelfServiceView('myTargets');
      } else if ((user.module_permissions || []).includes('target_reports')) {
        setSelfServiceView(null);
        window.dispatchEvent(new CustomEvent('credence:open-admin-module', { detail: 'target_reports' }));
      }
    };
    window.addEventListener('credence:open-target', onOpen);
    return () => window.removeEventListener('credence:open-target', onOpen);
  }, [user]);
  // A Mobile Bill alert (MobileBillRoutes.ts): a new limit request with no
  // approval chain opens HR's Mobile Bill; anything else opens My SIM & Bill.
  useEffect(() => {
    const onOpen = (e: Event) => {
      if (!user) return;
      const title = String((e as CustomEvent).detail?.title || '');
      const isHr = user.role === 'superadmin' || (user.module_permissions || []).includes('mobile_bill');
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      if (isHr && title === 'Mobile Limit Request') {
        setSelfServiceView(null);
        window.dispatchEvent(new CustomEvent('credence:open-admin-module', { detail: 'mobile_bill' }));
      } else if (user.role === 'superadmin' || !!user.can_view_mobile_bill || isHr) {
        setSelfServiceView('myMobileSim');
      }
    };
    window.addEventListener('credence:open-mobile-bill', onOpen);
    return () => window.removeEventListener('credence:open-mobile-bill', onOpen);
  }, [user]);
  // A Loan / Advance alert (LoanRequestRoutes.ts): one for Payroll to decide
  // opens Payroll -> Loans & Advances -> Approvals; anything else opens My
  // Loan / Advance.
  useEffect(() => {
    const onOpen = (e: Event) => {
      if (!user) return;
      const title = String((e as CustomEvent).detail?.title || '');
      const isPayroll = user.role === 'superadmin' || (user.module_permissions || []).includes('payroll');
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      if (isPayroll && /^(New Loan \/ Advance Request|Loan \/ Advance Request Ready for Decision|Loan Ready to Pay)$/.test(title)) {
        try {
          sessionStorage.setItem('payroll_tab', 'loans');
          // "Loan Ready to Pay" (LoanPlan.ts) opens the To Pay list.
          sessionStorage.setItem('loans_subtab', title === 'Loan Ready to Pay' ? 'topay' : 'approvals');
        } catch {
          // storage unavailable
        }
        setSelfServiceView(null);
        setTimeout(() => setSelfServiceView('payroll'), 0);
      } else if (user.role === 'superadmin' || !!user.can_view_loan_request) {
        setSelfServiceView('myLoans');
      }
    };
    window.addEventListener('credence:open-loan', onOpen);
    return () => window.removeEventListener('credence:open-loan', onOpen);
  }, [user]);
  // A salary-sheet alert (PayrollApprovalRoutes.ts) opens Payroll -> Approval.
  useEffect(() => {
    const onOpen = () => {
      if (!user || !(user.role === 'superadmin' || (user.module_permissions || []).includes('payroll'))) return;
      try {
        sessionStorage.setItem('payroll_tab', 'approval');
      } catch {
        // storage unavailable
      }
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(false);
      setSelfServiceView(null);
      setTimeout(() => setSelfServiceView('payroll'), 0);
    };
    window.addEventListener('credence:open-payroll-approval', onOpen);
    return () => window.removeEventListener('credence:open-payroll-approval', onOpen);
  }, [user]);

  if (!token || !user) {
    return (
      <>
        <AuthScreen
          onLoginSuccess={handleLoginSuccess}
          notice={
            sharedIn && (
              <div role="status" data-testid="share-sign-in" className="mb-4 rounded-2xl p-3 flex items-center gap-3 text-left" style={{ background: 'rgba(255,106,0,0.10)' }}>
                <img src="/icons/chat-192.png" alt="" className="w-10 h-10 rounded-full shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold" style={{ color: 'var(--g-text)' }}>Sign in first</p>
                  <p className="text-[13px] leading-snug" style={{ color: 'var(--g-text-muted)' }}>
                    {sharedIn.total ? `Your ${sharedWhat(sharedIn)} ${sharedIn.total === 1 ? 'is' : 'are'} kept. You can send ${sharedIn.total === 1 ? 'it' : 'them'} right after signing in.` : 'What you shared is kept. You can send it right after signing in.'}
                  </p>
                </div>
                <button type="button" onClick={clearShareIn} aria-label="Don't send" className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ color: 'var(--g-text-muted)' }}>
                  <X className="w-4 h-4" />
                </button>
              </div>
            )
          }
        />
        {/* Android app: a newer APK is on the server (AppUpdatePrompt.tsx). */}
        <AppUpdatePrompt />
        {pullToRefreshIndicator}
        {pullToRefreshFullscreenLoader}
        {backToServerBadge}
        {showExitPrompt && (
          <div
            className="fixed left-1/2 -translate-x-1/2 z-[100] px-4 py-2.5 rounded-full text-sm font-medium text-white shadow-lg"
            style={{
              // Above the bottom bar (it sat on top of it and was easy to miss).
              bottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 104px)',
              background: 'rgba(15, 23, 42, 0.92)'
            }}
          >
            Press back again to exit
          </div>
        )}
      </>
    );
  }

  // "Chat" — on the web (desktop/mobile browser), opens in its own new
  // browser tab (/chat, see ChatStandalone.tsx + main.tsx) instead of taking
  // over this tab's main area, so a conversation stays open and reachable
  // (its own tab, its own back/forward history) while the rest of the app
  // keeps working here. Inside the Android APK there's no such thing as "a
  // new tab" — it's one WebView — so native keeps the original in-app panel
  // behavior.
  const openChat = () => {
    if (!chatOn) return;
    // A phone (the app, a phone browser, an iPhone Home Screen app) opens
    // Chat full screen inside the app — a new tab there is awkward, and from
    // a Home Screen app it would leave for Safari. A computer keeps its own tab.
    const phone = window.matchMedia?.('(max-width: 767px)').matches || document.documentElement.dataset.appShell === '1';
    // Installed from the browser (PC taskbar / Start menu app): its window
    // has no browser Back button, so Chat opens inside the app too, with its
    // own Back (ChatPanel) — a /chat window there had no way back.
    if (Capacitor.isNativePlatform() || phone || isStandalone()) {
      setSelfServiceView(null);
      setShowProfilePage(false);
      setShowChat(true);
    } else {
      window.open('/chat', '_blank', 'noopener');
    }
  };

  // Used only by the docked FloatingChatButton (bottom-right corner) — that
  // button is explicitly meant to open Chat as a centered popup card, sized
  // like the New Leave Application modal, rather than a full-screen takeover
  // or a new browser tab. See showChatPopup's render block below.
  const openChatPopup = () => {
    if (!chatOn) return;
    setShowChatPopup(true);
  };

  // UserPanel's desktopActiveSection/mobileActiveSection values don't share
  // GlobalSidebar's own item keys 1:1 (different naming/grouping) — this
  // translates one into the other. Sections with no matching sidebar item
  // (e.g. Notice Board, or no section open at all on mobile) return null,
  // which just means nothing gets highlighted.
  const mapUserSectionToSidebarKey = (section: string | null): string | null => {
    switch (section) {
      case 'dashboard': return 'dashboard';
      case 'budget': return 'entry';
      case 'jobs': return 'jobs';
      case 'entries': return 'entryDetails';
      case 'jobEdit': return 'jobEdit';
      case 'claim':
      case 'claims': return 'userMovementClaims';
      case 'billClaim': return 'userBillClaims';
      case 'leave': return 'leaveApplication';
      case 'timesheet': return 'timesheet';
      case 'employeeDirectory': return 'employeeDirectory';
      case 'noticeBoard': return 'noticeBoard';
      default: return null;
    }
  };

  // mobileActiveSection isn't actually mobile-only for these values — per
  // UserPanel.tsx's showingClaimsPage, Check In/Out/My Claims/Conveyance
  // Bill Claim/Leave/Timesheet/Employee Directory/Notice Board show as their
  // OWN page on desktop too, driven by this same state. desktopActiveSection
  // only ever covers Entry/Jobs/Entry Details/Job Edit/Dashboard, so on
  // desktop these need to be checked first, before falling back to it.
  const CLAIMS_TYPE_SECTIONS = new Set([
    'claim', 'claims', 'billClaim', 'leave', 'timesheet', 'employeeDirectory', 'noticeBoard'
  ]);

  // Which GlobalSidebar item currently matches what's actually on screen —
  // computed separately for the mobile overlay drawer and the desktop
  // persistent column since UserPanel tracks a distinct "current section"
  // for each (see userActiveSection above). Everything else (Self Service,
  // Admin Panel, Chat) is the same regardless of viewport.
  const computeSidebarActiveKey = (viewport: 'mobile' | 'desktop'): string | null => {
    if (showChat) return 'chat';
    if (showAlertsPage) return 'alerts';
    if (showProfilePage) return null;
    if (selfServiceView) return selfServiceView;
    if (isAdminView && adminActiveTab === 'hr_operations') {
      const byTab: Record<string, string> = {
        dashboard: 'hr_operations',
        actions: 'hr_operations_actions',
        grievance: 'grievance_disciplinary',
        service_book: 'hr_operations_service_book',
        letters: 'hr_operations_letters',
        onboarding: 'hr_operations_onboarding',
        increments: 'hr_operations_increments',
        reports: 'hr_operations_reports',
        requisitions: 'hr_operations_requisitions',
        settings: 'hr_operations_settings'
      };
      return byTab[hrOpsTab] || 'hr_operations';
    }
    if (isAdminView && adminActiveTab === 'developer_options') return devOpsTab === 'client' ? 'developer_api_client' : 'developer_api_service';
    if (isAdminView) return adminActiveTab === 'dashboard' ? 'admin_dashboard' : adminActiveTab;
    if (viewport === 'mobile') return mapUserSectionToSidebarKey(userActiveSection.mobile);
    if (userActiveSection.mobile && CLAIMS_TYPE_SECTIONS.has(userActiveSection.mobile)) {
      return mapUserSectionToSidebarKey(userActiveSection.mobile);
    }
    return mapUserSectionToSidebarKey(userActiveSection.desktop);
  };

  // Shared nav handlers for GlobalSidebar — identical for the mobile overlay
  // drawer (hamburger-triggered, unchanged) and the persistent desktop
  // column that now sits beside <main> (see the layout below), so both stay
  // in sync automatically instead of drifting apart as two copies.
  const sidebarNavProps = {
    user,
    token: token || '',
    photoVersion,
    onLogout: handleLogout,
    onOpenApkInfo: () => setIsApkModalOpen(true),
    onGoToDashboard: () => {
      setSelfServiceView(null);
      setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
      setViewMode('user');
      // Also reset UserPanel's own persisted section (mobile tile menu /
      // desktop tab) back to the dashboard default — see dashboardNavRequest
      // and UserPanel.tsx's effect on it. Without this, switching viewMode
      // to 'user' alone isn't enough: UserPanel keeps showing whichever
      // section (e.g. a Claims page) was previously active or restored from
      // localStorage on the last reload.
      setDashboardNavRequest({ ts: Date.now() });
    },
    onGoToJobsTab: (target: 'entry' | 'jobs' | 'entryDetails' | 'jobEdit') => {
      setSelfServiceView(null);
      setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
      setViewMode('user');
      setJobsNavRequest({ target, ts: Date.now() });
    },
    onGoToBillClaims: (target: 'movementClaims' | 'billClaim' | 'noticeBoard') => {
      setSelfServiceView(null);
      setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
      setViewMode('user');
      setClaimsNavRequest({ target, ts: Date.now() });
    },
    onGoToAdminClaims: (target: 'claims' | 'bill_claim') => {
      setSelfServiceView(null);
      setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
      setViewMode('admin');
      setClaimsNavRequest({ target: target === 'claims' ? 'movementClaims' : 'billClaim', ts: Date.now() });
    },
    onGoToAdminModule: (target: Exclude<AdminModuleKey, 'claims' | 'bill_claim'> | 'bill_claim_policy' | 'reports_insights' | 'data_import' | 'dashboard' | 'servers' | 'permanent_delete_log' | 'companies' | 'devices' | 'active_users' | 'chat_data') => {
      setSelfServiceView(null);
      setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
      setViewMode('admin');
      setAdminNavRequest({ target, ts: Date.now() });
    },
    onGoToSelfServiceTab: (target: 'leaveApplication' | 'leaveManagement' | 'timesheet' | 'approveApplications' | 'payroll' | 'employeeDirectory' | 'resignation' | 'assetManagement' | 'vehicleManagement' | 'myCases' | 'myLetters' | 'teamAttendance' | 'myTasks' | 'myMobileSim' | 'myLoans' | 'myTargets' | 'credenceMail' | 'myRoster' | 'myOt' | 'teamOt' | 'myBreak' | 'mySignatures' | 'myPayslips' | 'materialReceive' | 'myRequisitions') => {
      setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
      if (target === 'leaveApplication') {
        // Routes into UserPanel's own mobileActiveSection = 'leave' instead
        // of this file's separate selfServiceView state — the SAME
        // LeaveReviewPage.tsx the Dashboard's Leave Summary card and mobile
        // bottom nav already open, so there's exactly one Leave Application
        // interface regardless of entry point (see leaveNavRequest above and
        // LeaveNavRequest in types.ts). Switches into the User Panel first,
        // same as onGoToJobsTab/onGoToBillClaims above.
        setSelfServiceView(null);
        setViewMode('user');
        setLeaveNavRequest({ ts: Date.now() });
        return;
      }
      setSelfServiceView(target);
    },
    onOpenProfile: () => {
      setSelfServiceView(null);
      setShowChat(false);
      setShowAlertsPage(false);
      setShowProfilePage(true);
    },
    onOpenChat: openChat,
    onOpenAlerts: () => {
      setSelfServiceView(null);
      setShowProfilePage(false);
      setShowChat(false);
      setShowAlertsPage(true);
    },
    onOpenErp360: openErp360,
  };

  return (
    <div
      className="min-h-screen flex flex-col selection:bg-indigo-500 selection:text-white"
      style={{ color: 'var(--g-text)' }}
    >
      {/* A password HR set (e.g. a New Joiner just approved) is replaced
          before anything else. */}
      {user.must_change_password && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[1100] flex items-center justify-center p-4" role="presentation">
          <div className="w-full max-w-sm" role="dialog" aria-modal="true" aria-label="Set a new password">
            <div className="liquid-glass liquid-glass-in rounded-[32px] p-5">
              <ChangeTempPassword
                bare
                token={token}
                currentLabel="Current password"
                intro="Welcome! Set a new password only you know before you start."
                onDone={() =>
                  setUser((prev) => {
                    if (!prev) return prev;
                    const next = { ...prev, must_change_password: false };
                    localStorage.setItem('mpr_user', JSON.stringify(next));
                    return next;
                  })
                }
              />
              <button type="button" onClick={handleLogout} className="mt-3 w-full text-xs font-semibold text-slate-500 hover:text-slate-800">
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}
      {pullToRefreshIndicator}
      {pullToRefreshFullscreenLoader}
      {backToServerBadge}
      {erp360Error && (
        <div className="fixed top-3 left-3 right-3 sm:left-auto z-[100] sm:max-w-sm rounded-xl bg-rose-600 text-white text-sm px-4 py-3 shadow-lg flex items-start gap-3">
          {/* Long setting names (ERP360_APP_SECRET…) break instead of running off a phone screen. */}
          <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{erp360Error}</span>
          <button type="button" onClick={() => setErp360Error(null)} className="shrink-0 opacity-80 hover:opacity-100" aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
      {erp360Loading && (
        <div className="fixed top-3 right-3 z-[100] max-w-sm rounded-xl bg-slate-800 text-white text-sm px-4 py-3 shadow-lg">
          Opening 360 ERP…
        </div>
      )}
      <Navbar
        user={user}
        token={token || ''}
        photoVersion={photoVersion}
        isProfilePageOpen={showProfilePage}
        onLogout={handleLogout}
        onOpenApkInfo={() => setIsApkModalOpen(true)}
        viewMode={canSwitchPanels ? viewMode : undefined}
        onViewModeChange={
          canSwitchPanels
            ? (mode) => {
                // Same stuck-on-Self-Service issue as the nav handlers below —
                // the Admin Panel/User Panel switcher needs to exit Self
                // Service too, or it stays stuck showing the Self Service page.
                setSelfServiceView(null);
                setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
                setViewMode(mode);
              }
            : undefined
        }
        onGoToDashboard={() => {
          // Same "leave Self Service, land on the User Panel dashboard" reset
          // GlobalSidebar's own Dashboard link already uses (see below) — the
          // logo now does the same thing on desktop. Also bumps
          // dashboardNavRequest (see sidebarNavProps.onGoToDashboard above)
          // so UserPanel resets its own persisted section too, instead of
          // staying stuck on whichever section was previously active.
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          setViewMode('user');
          setDashboardNavRequest({ ts: Date.now() });
        }}
        onGoToMovementClaims={() => {
          // Self Service (Leave Application/Management/Approvals) and
          // ProfilePage both take over the whole main area (see the `main`
          // block below) and only ever clear themselves via their own "Back"
          // button — so without this, clicking Claims/Jobs/Budget/Manage/
          // Workforce while sitting on one of those pages left the UI stuck
          // showing that page forever, since selfServiceView/showProfilePage
          // stayed set and kept winning the ternary below regardless of
          // claimsNavRequest/jobsNavRequest/adminNavRequest changing
          // underneath it. Every other nav handler below needs the same reset.
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          setClaimsNavRequest({ target: 'movementClaims', ts: Date.now() });
        }}
        onGoToBillClaim={() => {
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          setClaimsNavRequest({ target: 'billClaim', ts: Date.now() });
        }}
        onGoToJobsTab={(target) => {
          // Every "Jobs" menu target lives only in the User Panel — the mirror
          // image of "Budget" below forcing 'admin' — so make sure an account
          // with the Admin<->User panel-switcher is actually looking at the
          // User Panel before UserPanel's own effect (below) tries to jump to
          // that section.
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          if (canSwitchPanels) setViewMode('user');
          setJobsNavRequest({ target, ts: Date.now() });
        }}
        onGoToBudgetTab={(target) => {
          // Every "Budget" menu target lives only in the Admin Panel — unlike
          // Claims above, so make sure an account with the Admin<->User
          // panel-switcher is actually looking at the Admin Panel before
          // AdminPanel's own effect (below) tries to jump to that tab.
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          if (canSwitchPanels) setViewMode('admin');
          setAdminNavRequest({ target, ts: Date.now() });
        }}
        onGoToManageTab={(target) => {
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          if (canSwitchPanels) setViewMode('admin');
          setAdminNavRequest({ target, ts: Date.now() });
        }}
        onGoToWorkforceTab={(target) => {
          setSelfServiceView(null);
          setShowProfilePage(false);
          setShowChat(false);
          setShowAlertsPage(false);
          if (canSwitchPanels) setViewMode('admin');
          setAdminNavRequest({ target, ts: Date.now() });
        }}
        // Same handler GlobalSidebar uses, so the Alerts bell's "Leave
        // Application" jump routes into UserPanel's Leave page (a plain
        // selfServiceView = 'leaveApplication' rendered nothing).
        onGoToSelfServiceTab={sidebarNavProps.onGoToSelfServiceTab}
        onOpenMobileMenu={() => setGlobalSidebarOpen(true)}
        onOpenProfile={() => {
          setSelfServiceView(null);
          setShowChat(false);
          setShowAlertsPage(false);
          setShowProfilePage(true);
        }}
        onOpenChat={openChat}
        isChatOpen={showChat}
        onOpenAlerts={sidebarNavProps.onOpenAlerts}
        // The blended phone header's round Back: the same step as the
        // phone's own Back button (a page's open popup first, then the page).
        onPageBack={() => {
          if (!closeTopmostOrReturnFalse()) pageBackRef.current();
        }}
      />

      {/* Mobile-only overlay drawer (see Navbar.tsx's md:hidden hamburger) —
          never opens on md-and-up screens; the persistent column just below
          is what desktop web shows instead. */}
      <GlobalSidebar
        variant="overlay"
        open={globalSidebarOpen}
        onClose={() => setGlobalSidebarOpen(false)}
        onOpen={() => setGlobalSidebarOpen(true)}
        // Home screen (Dashboard): swipe right from anywhere opens the menu.
        swipeAnywhere={
          !showChat && !showAlertsPage && !showProfilePage && !selfServiceView &&
          (isAdminView ? adminActiveTab === 'dashboard' : userActiveSection.mobile === null)
        }
        activeKey={computeSidebarActiveKey('mobile')}
        {...sidebarNavProps}
      />

      {/* Row below the header: the persistent desktop sidebar (hidden below
          md — see GlobalSidebar's isPersistent branch) beside the main
          content column. On mobile this is just <main>/<footer> stacked as
          before, since the sidebar renders nothing there. */}
      <div className="flex-1 flex flex-col md:flex-row">
        <GlobalSidebar
          variant="persistent"
          open={true}
          onClose={() => {}}
          activeKey={computeSidebarActiveKey('desktop')}
          {...sidebarNavProps}
        />

        <div className="flex-1 min-w-0 flex flex-col">
      <main className="flex-1">
        {/* While a page's code downloads it shows a placeholder at once,
            never a blank page: the User Dashboard its own layout
            (UserDashboardSkeleton), HR Operations its page skeleton, any
            other Admin Panel tab AdminPageSkeleton, Chat / Alerts a list
            skeleton, a Self Service page its own shape (SelfPageSkeleton),
            every other page the generic loader. An error on a
            page (or its code failing to download after a deploy) shows a
            card instead of a white screen (AppErrorBoundary). */}
        <AppErrorBoundary resetKey={`${isAdminView}|${selfServiceView}|${showChat}|${showAlertsPage}|${showProfilePage}|${adminActiveTab}`}>
        <Suspense
          fallback={
            isAdminView && !showProfilePage && !selfServiceView && !showChat && !showAlertsPage && (adminNavRequest?.target || (adminUrlEnabled() && adminPathToTab(window.location.pathname)) || adminActiveTab) === 'hr_operations' ? (
              <HrOpsPageSkeleton />
            ) : showChat || showAlertsPage ? (
              <ListPageSkeleton />
            ) : isAdminView && !showProfilePage && !selfServiceView ? (
              <AdminPageSkeleton />
            ) : !showProfilePage && !selfServiceView ? (
              <UserDashboardSkeleton showAttendance={!!user?.can_use_attendance} showLeaveSummary={!!user?.can_view_leave_summary} showTracking={user?.role === 'superadmin' || (user?.module_permissions || []).includes('tracking')} />
            ) : !showProfilePage && selfServiceView ? (
              // A Self Service page: its own shape and phone-header name.
              <SelfPageSkeleton view={selfServiceView} />
            ) : (
              <AppLoader />
            )
          }
        >
        {showChat && chatOn && iconLaunch?.mode === 'chat' && <ChatCoverDone launch={iconLaunch.n} />}
        {showChat && chatOn ? (
          <ChatPanel
            user={user}
            token={token || ''}
            onBack={() => setShowChat(false)}
            onOpenHr={
              chatAppMode
                ? () => {
                    setChatAppMode(false);
                    setShowChat(false);
                  }
                : undefined
            }
            initialRoomId={pendingChatRoomId}
            onInitialRoomHandled={() => setPendingChatRoomId(null)}
            onOpenProfile={() => {
              setShowChat(false);
              setShowProfilePage(true);
            }}
          />
        ) : showAlertsPage ? (
          <AlertsPage
            token={token || ''}
            onBack={() => setShowAlertsPage(false)}
            onOpenLeaveApplication={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToSelfServiceTab('leaveApplication');
            }}
            onOpenApproveApplications={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToSelfServiceTab('approveApplications');
            }}
            onOpenVehicleManagement={(target) => {
              setShowAlertsPage(false);
              requestQuickAccessTab('bookRide', target || 'status');
              sidebarNavProps.onGoToSelfServiceTab('vehicleManagement');
            }}
            onOpenBillClaim={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToBillClaims('billClaim');
            }}
            onOpenMyAsset={(target) => {
              setShowAlertsPage(false);
              requestQuickAccessTab('myAsset', target);
              sidebarNavProps.onGoToSelfServiceTab('assetManagement');
            }}
            onOpenResignation={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToSelfServiceTab('resignation');
            }}
            onOpenMyCases={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToSelfServiceTab('myCases');
            }}
            canOpenGrievanceAdmin={!!user && (user.role === 'superadmin' || (user.module_permissions || []).includes('grievance_disciplinary'))}
            onOpenMyLetters={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToSelfServiceTab('myLetters');
            }}
            onOpenHrOperations={() => {
              setShowAlertsPage(false);
              sidebarNavProps.onGoToAdminModule('hr_operations');
            }}
          />
        ) : showProfilePage ? (
          <Suspense fallback={<ListPageSkeleton />}>
          <ProfilePage
            user={user}
            token={token || ''}
            photoVersion={photoVersion}
            onBack={() => setShowProfilePage(false)}
            onLogout={handleLogout}
            onPhotoUpdated={() => {
              refreshAvatars();
              setPhotoVersion((v) => v + 1);
            }}
            onProfileNameUpdated={(fullName) => {
              // Keep the header/sidebar avatar+name (and the cached user in
              // localStorage) in sync immediately after Personal Data is
              // saved, rather than waiting for the next /api/auth/me refresh.
              setUser((prev) => {
                if (!prev) return prev;
                const merged = { ...prev, name: fullName };
                localStorage.setItem('mpr_user', JSON.stringify(merged));
                return merged;
              });
            }}
          />
          </Suspense>
        ) : selfServiceView === 'leaveManagement' ? (
          <LeaveManage token={token} user={user} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'approveApplications' ? (
          <ApproveApplications token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'timesheet' ? (
          <Timesheet token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'payroll' ? (
          <PayrollModule token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'employeeDirectory' ? (
          <EmployeeDirectory token={token} user={user} onBack={() => setSelfServiceView(null)} isActive />
        ) : selfServiceView === 'resignation' ? (
          <MyResignation token={token} user={user} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'assetManagement' ? (
          // AssetManagement.tsx now carries its own Leave-Application-style
          // header/back link (see AssetManagement.tsx's return) — same
          // component ProfilePage -> Settings -> Asset Management renders,
          // so the sidebar entry point and the Profile entry point land on
          // an identical page.
          <AssetManagement onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myCases' ? (
          <MyCases token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myTasks' ? (
          <MyTasks token={token} user={user} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myMobileSim' ? (
          <MyMobileSim token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myLoans' ? (
          <MyLoans token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'credenceMail' && canOpenSelfView('credenceMail', user) ? (
          <CredenceMail token={token} user={user} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myOt' && canOpenSelfView('myOt', user) ? (
          <MyOvertime token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'teamOt' && canOpenSelfView('teamOt', user) ? (
          <OtApprovalPanel token={token} selfService onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myRoster' && canOpenSelfView('myRoster', user) ? (
          <MyRoster token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myBreak' && canOpenSelfView('myBreak', user) ? (
          <MyBreak token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'mySignatures' && canOpenSelfView('mySignatures', user) ? (
          <MySignatures token={token} user={user} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'materialReceive' && canOpenSelfView('materialReceive', user) ? (
          <div className="w-full px-4 sm:px-6 lg:px-8 pt-3 pb-28 md:pb-8">{!Capacitor.isNativePlatform() && <div className="hidden md:block"><ModulePath path={['Self Service', 'PEPM Operation', 'Material Receive']} /></div>}<MaterialReceive token={token} canTakeBack={user.role === 'superadmin' || !!user.can_return_dispatch} /></div>
        ) : selfServiceView === 'myRequisitions' && canOpenSelfView('myRequisitions', user) ? (
          <MyRequisitions token={token} userName={user.name} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myPayslips' && canOpenSelfView('myPayslips', user) ? (
          <MyPayslips token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myTargets' ? (
          <MyTargets token={token} user={user} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'myLetters' ? (
          <MyLetters token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'teamAttendance' ? (
          <TeamAttendance token={token} onBack={() => setSelfServiceView(null)} />
        ) : selfServiceView === 'vehicleManagement' ? (
          // VehicleManagement.tsx (Book a Ride/Ride Status) — same header-
          // less wrapper pattern as My Asset just above.
          <div className="w-full min-h-[calc(100vh-4rem)]">
            {/* Web: full content width (map beside the booking panel, Ride Status
                in two columns) instead of a narrow phone-width column. */}
            <div className={`mx-auto px-4 pt-3 pb-28 ${Capacitor.isNativePlatform() ? 'max-w-3xl' : 'max-w-3xl lg:max-w-none lg:px-8 lg:pb-8'}`}>
              {!Capacitor.isNativePlatform() && bookRideWide && <ModulePath path={['Self Service', 'Book a Ride']} />}
              {/* Phone: the title is in the header (VehicleManagement sets it)
                  and the phone's Back leaves — no row of its own here. */}
              <div className={`items-center gap-2 mb-3 ${bookRideWide ? 'flex' : 'hidden'}`}>
                <button
                  type="button"
                  onClick={() => setSelfServiceView(null)}
                  className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-black/5 transition-colors"
                  style={{ color: 'var(--g-text-muted)' }}
                  aria-label="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h1 className="text-base font-bold flex items-center gap-2">
                  <Car className="w-5 h-5 text-blue-600 shrink-0" /> Book a Ride
                </h1>
              </div>
              <VehicleManagement user={user} onBack={() => setSelfServiceView(null)} />
            </div>
          </div>
        ) : isAdminView ? (
          <AdminPanel
            token={token}
            user={user}
            claimsNavRequest={claimsNavRequest}
            adminNavRequest={adminNavRequest}
            onActiveTabChange={setAdminActiveTab}
          />
        ) : (
          <>
            <DashboardPanel
              token={token}
              user={user}
              claimsNavRequest={claimsNavRequest}
              jobsNavRequest={jobsNavRequest}
              dashboardNavRequest={dashboardNavRequest}
              leaveNavRequest={leaveNavRequest}
              onActiveSectionChange={setUserActiveSection}
              onOpenBookRide={(tab) => {
                requestQuickAccessTab('bookRide', tab);
                sidebarNavProps.onGoToSelfServiceTab('vehicleManagement');
              }}
              onOpenMyAsset={(target) => {
                requestQuickAccessTab('myAsset', target);
                sidebarNavProps.onGoToSelfServiceTab('assetManagement');
              }}
              onOpenSelfService={(target) => {
                if (target === 'chat') sidebarNavProps.onOpenChat();
                else if (target === 'alerts') sidebarNavProps.onOpenAlerts();
                else if (target === 'erp360') sidebarNavProps.onOpenErp360();
                else sidebarNavProps.onGoToSelfServiceTab(target);
              }}
            />
            {/* Superadmin/Admin-authored Notice popup — only shown on the plain
                User's dashboard, right after they land here post-login. */}
            <NoticePopup token={token} user={user} />
          </>
        )}
        </Suspense>
        </AppErrorBoundary>
      </main>

      {/* This footer line is desktop-web only — hidden on the Capacitor APK
          and on phone-width web (mobile browser, iPhone Home Screen) so a
          phone looks the same everywhere. */}
      {!Capacitor.isNativePlatform() && (
        // No band of its own: small, quiet text on the page's own background,
        // right at the bottom.
        <footer className="hidden md:block mt-auto pt-2 pb-1.5 text-center text-[10px] leading-tight text-slate-400">
          <p>CredenceHR — an in-house application of Credence Housing Limited</p>
          <p className="opacity-80">&copy; 2026 Credence Housing Limited. All rights reserved.</p>
        </footer>
      )}
        </div>
      </div>

      <ApkModal
        isOpen={isApkModalOpen}
        onClose={() => setIsApkModalOpen(false)}
      />

      {/* Docked chat launcher — web only (see the component's own md:flex),
          bottom-right, above everything else. Navbar's ChatBell up top still
          opens the same place; this is just a second, always-visible way in.
          Hidden while the native in-app Chat page or this button's own popup
          is already open. */}
      {chatOn && <FloatingChatButton token={token || ''} onOpenChat={openChatPopup} hidden={showChat || showChatPopup} />}

      {/* CredenceHR AI Assistant (AiAssistant.tsx) — every account unless switched
          off in Module Access; its buttons open the page an answer is about. */}
      <Suspense fallback={null}>
      <AiAssistant
        token={token || ''}
        user={user}
        hidden={showChat || showChatPopup}
        onNavigate={(nav) => {
          const [kind, target] = nav.split(':');
          if (nav === 'home') return sidebarNavProps.onGoToDashboard();
          if (nav === 'profile') return sidebarNavProps.onOpenProfile();
          // Profile -> My Service Book (ProfilePage.tsx).
          if (nav === 'profile:service_book') {
            try {
              sessionStorage.setItem('profile_open', 'service_book');
            } catch {
              // storage unavailable — the event below still opens it
            }
            sidebarNavProps.onOpenProfile();
            setTimeout(() => window.dispatchEvent(new CustomEvent('credence:profile-open', { detail: 'service_book' })), 0);
            return;
          }
          if (kind === 'self') return sidebarNavProps.onGoToSelfServiceTab(target as Parameters<typeof sidebarNavProps.onGoToSelfServiceTab>[0]);
          if (kind === 'claims') return sidebarNavProps.onGoToBillClaims(target as 'movementClaims' | 'billClaim');
          if (kind === 'admin') {
            if (target === 'claims' || target === 'bill_claim') return sidebarNavProps.onGoToAdminClaims(target);
            return sidebarNavProps.onGoToAdminModule(target as Parameters<typeof sidebarNavProps.onGoToAdminModule>[0]);
          }
          if (kind === 'hrops') {
            try {
              sessionStorage.setItem('hr_ops_tab', target);
            } catch {
              // storage unavailable — the panel opens on its default tab
            }
            sidebarNavProps.onGoToAdminModule('hr_operations');
            setTimeout(() => window.dispatchEvent(new CustomEvent('credence:hr-ops-tab', { detail: target })), 0);
          }
        }}
      />
      </Suspense>

      {/* Chat audio/video calls — rings on any page; only for accounts with
          Calls access (Module Access -> "Also allow Audio / Video Calls"). */}
      {token && user && chatOn && (user.role === 'superadmin' || user.can_use_calls) && <CallLayer token={token} canShare={user.role === 'superadmin' || !!user.can_share_screen} canExtras={user.role === 'superadmin' || !!user.can_use_call_extras} canAdd={user.role === 'superadmin' || !!user.can_add_call_people} />}
      {token && user && chatOn && (user.role === 'superadmin' || user.can_use_calls) && <GroupCallLayer token={token} userId={user.id} userName={user.name} canShare={user.role === 'superadmin' || !!user.can_share_screen} />}
      {token && user && chatOn && (user.role === 'superadmin' || user.can_use_calls) && <CallSetupPrompt />}
      {token && user?.role === 'superadmin' && showPhotoApprovals && (
        <Suspense fallback={null}>
          <ProfilePhotoRequestsPopup
            token={token}
            onClose={() => setShowPhotoApprovals(false)}
            onChanged={announcePhotoCount}
          />
        </Suspense>
      )}

      {/* Android app: a newer APK is on the server (AppUpdatePrompt.tsx). */}
      <AppUpdatePrompt />

      {/* An account's first sign-in: the welcome slides (WelcomeSlides.tsx). */}
      {showWelcome && token && user && (
        <Suspense fallback={null}>
          <WelcomeSlides onDone={finishWelcome} canTour={tutorials} />
        </Suspense>
      )}
      {/* Tutorials: the list, and the guided tour running (GuidedTour.tsx). */}
      {tutorialsOpen && token && user && (
        <Suspense fallback={null}>
          <TutorialsSheet user={user} onClose={() => setTutorialsOpen(false)} />
        </Suspense>
      )}
      {activeTour && token && user && (
        <Suspense fallback={null}>
          <GuidedTour key={activeTour.id} tour={activeTour} onClose={closeTour} />
        </Suspense>
      )}

      {/* Website only: offer desktop notifications once (WebPushPrompt.tsx). */}
      {token && user && <WebPushPrompt token={token} userId={user.id} />}
      {/* Give feedback (More menu) + the 7-day "How do you like the app?" question. */}
      {token && user && canGiveFeedback(user) && <FeedbackHost key={user.id} token={token} />}

      {/* FloatingChatButton's popup — a large centered card (max-w-6xl, rounded-2xl, its own backdrop)
          instead of taking over the whole screen the way showChat above
          does. ChatPanel's own Back arrow is mobile-only (md:hidden), so
          this needs its own close button + backdrop-click-to-close. */}
      {showChatPopup && chatOn && user && (
        <div
          className="fixed inset-0 z-50 liquid-glass-backdrop flex items-center justify-center p-2 sm:p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setShowChatPopup(false); }}
        >
          <div
            className="chat-popup bg-white border border-slate-200 rounded-2xl max-w-6xl w-full overflow-hidden shadow-2xl flex flex-col relative"
            // clip: nothing inside can scroll the popup itself out of place (a browser that doesn't know it keeps overflow-hidden).
            style={{ height: '92vh', maxHeight: '920px', overflow: 'clip' }}
          >
            <button
              type="button"
              onClick={() => setShowChatPopup(false)}
              title="Close"
              aria-label="Close chat"
              className="absolute top-3 right-3 z-10 p-1.5 bg-white/90 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-full shadow transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
            <AfterPaint fallback={<ChatPanelShape />}>
              <Suspense fallback={<ChatPanelShape />}>
                <ChatPanel
                  user={user}
                  token={token || ''}
                  onBack={() => setShowChatPopup(false)}
                  variant="modal"
                />
              </Suspense>
            </AfterPaint>
          </div>
        </div>
      )}

      {showExitPrompt && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-[100] px-4 py-2.5 rounded-full text-sm font-medium text-white shadow-lg"
          style={{
            // Above the bottom bar (it sat on top of it and was easy to miss).
            bottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 104px)',
            background: 'rgba(15, 23, 42, 0.92)'
          }}
        >
          Press back again to exit
        </div>
      )}
    </div>
  );
}