/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, Camera, User as UserIcon, Briefcase, Building2, MapPin, AlertCircle } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';
import { PhotoRulesSheet } from './PhotoRulesSheet';
import { LoadingBlock } from './LoadingBlock';
import { PhotoCropSheet } from './PhotoCropSheet';

interface PersonalDataFormProps {
  token: string;
  onBack: () => void;
  // Called once Update succeeds, with the new "First Last" full name, so the
  // caller (ProfilePage -> App) can refresh the name shown in the header,
  // sidebar, and everywhere else `user.name` is used.
  onSaved: (fullName: string) => void;
  // Called right after a photo upload succeeds, so the caller (ProfilePage ->
  // App) can bump its photoVersion counter and refresh the Navbar/
  // GlobalSidebar avatar immediately instead of waiting for a page reload.
  onPhotoUpdated?: () => void;
}

interface PersonalData {
  first_name: string;
  last_name: string;
  date_of_birth: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  full_address: string | null;
  has_photo: boolean;
  position: string | null;
  department: string | null;
  // A new photo waiting for the Superadmin's approval, and the last refusal.
  photo_pending?: { id: number; requested_at: string } | null;
  photo_rejected?: { reason: string | null; decided_at: string } | null;
  // False for the Superadmin (and a joiner in onboarding): their photo goes straight in.
  photo_needs_approval?: boolean;
}

// Converts a File to a base64 string (no "data:...;base64," prefix), the same
// FileReader -> base64 approach already used for Bill Claim
// attachments and Budget Excel imports elsewhere in this app.
function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.split(',')[1] || '');
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

// My Personal Data — reachable from ProfilePage's "Personal Data" row.
// First Name/Last Name/Date of Birth/Address/Photo are editable and saved to
// user_profile_details (see profileRoutes.ts). Position and Department are
// shown read-only, synced live from the linked Employees record (all_employees
// via user_id) so this form never holds a second, driftable copy of either.
export const PersonalDataForm: React.FC<PersonalDataFormProps> = ({ token, onBack, onSaved, onPhotoUpdated }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  // The new photo while it waits for the Superadmin (the old one stays shown).
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  // The photo rules (PhotoRulesSheet) come before picking a photo that needs approval.
  const [rulesOpen, setRulesOpen] = useState(false);
  // The picked photo while its 1:1 part is chosen (PhotoCropSheet); nothing is sent before Use photo.
  const [cropFile, setCropFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);

  const [data, setData] = useState<PersonalData>({
    first_name: '',
    last_name: '',
    date_of_birth: null,
    country: null,
    state: null,
    city: null,
    full_address: null,
    has_photo: false,
    position: null,
    department: null
  });

  const authHeaders = { Authorization: `Bearer ${token}` };

  const loadPhoto = async () => {
    try {
      const res = await fetch(apiUrl('/api/profile/photo'), { headers: authHeaders, cache: 'no-store' });
      if (!res.ok || res.status === 204) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = url;
      setPhotoUrl(url);
    } catch {
      // No photo yet, or offline — the placeholder avatar stays up.
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(apiUrl('/api/profile/personal-data'), { headers: authHeaders });
        if (!res.ok) throw new Error('Could not load your Personal Data.');
        const json = await res.json();
        if (cancelled) return;
        setData(json);
        if (json.has_photo) await loadPhoto();
        if (json.photo_pending) {
          const pr = await fetch(apiUrl('/api/profile/photo/pending'), { headers: authHeaders, cache: 'no-store' }).catch(() => null);
          if (pr && pr.ok && pr.status !== 204 && !cancelled) setPendingUrl(URL.createObjectURL(await pr.blob()));
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Could not load your Personal Data.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handlePhotoPick = () => (data.photo_needs_approval ? setRulesOpen(true) : fileInputRef.current?.click());

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) pickFile(file);
  };
  const pickFile = (file: File) => {
    setError(null);

    if (!/^image\/(jpeg|jpg|png)$/i.test(file.type)) {
      setError('Photo must be a JPEG or PNG image.');
      return;
    }
    setCropFile(file);
  };
  const uploadPhoto = async (photo: Blob) => {
    setError(null);
    setUploadingPhoto(true);
    try {
      const base64 = await fileToBase64(photo);
      const res = await fetch(apiUrl('/api/profile/photo'), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ photo_base64: base64, photo_mimetype: photo.type })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Could not upload the photo.');

      if (json.pending) {
        // Waits for the Superadmin: the current photo stays, the new one is shown apart.
        setPendingUrl(URL.createObjectURL(photo));
        setData((prev) => ({ ...prev, photo_pending: { id: json.id, requested_at: new Date().toISOString() }, photo_rejected: null }));
        return;
      }
      // Show the new photo immediately rather than waiting on a round-trip
      // GET — same instant-preview approach as elsewhere in the app.
      const localUrl = URL.createObjectURL(photo);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = localUrl;
      setPhotoUrl(localUrl);
      setData((prev) => ({ ...prev, has_photo: true }));
      onPhotoUpdated?.();
    } catch (err: any) {
      setError(err.message || 'Could not upload the photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const cancelPending = async () => {
    if (!(await confirmDialog('Cancel the new photo you sent for approval? Your current photo stays.'))) return;
    try {
      const res = await fetch(apiUrl('/api/profile/photo/pending'), { method: 'DELETE', headers: authHeaders });
      if (!res.ok) throw new Error('Could not cancel it.');
      setPendingUrl(null);
      setData((prev) => ({ ...prev, photo_pending: null }));
    } catch (err: any) {
      setError(err.message || 'Could not cancel it.');
    }
  };

  const update = (field: keyof PersonalData) => (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => setData((prev) => ({ ...prev, [field]: e.target.value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data.first_name.trim()) {
      setError('First Name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(apiUrl('/api/profile/personal-data'), {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          first_name: data.first_name.trim(),
          last_name: data.last_name.trim(),
          date_of_birth: data.date_of_birth || null,
          country: data.country || null,
          state: data.state || null,
          city: data.city || null,
          full_address: data.full_address || null
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Could not save your Personal Data.');
      onSaved(json.name || `${data.first_name.trim()} ${data.last_name.trim()}`.trim());
      onBack();
    } catch (err: any) {
      setError(err.message || 'Could not save your Personal Data.');
    } finally {
      setSaving(false);
    }
  };

  const initial = (data.first_name || '?').trim().charAt(0).toUpperCase();

  return (
    <div className="w-full min-h-[calc(100vh-4rem)]" style={{ background: 'var(--g-surface-muted)' }}>
      {/* max-w-lg is the phone width; on desktop that left this as a 512px
          strip down the middle of the page. pb-28 is only there to clear the
          Update bar, which stops being fixed at md (see below). */}
      <div className="max-w-lg md:max-w-5xl mx-auto px-4 md:px-6 pt-3 pb-28 md:pb-10">
        <div className="flex items-center gap-2 mb-3">
          <button
            type="button"
            onClick={onBack}
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-black/5 transition-colors"
            style={{ color: 'var(--g-text-muted)' }}
            aria-label="Back"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <h1 className="text-base font-bold">Personal Data</h1>
        </div>

        {loading ? (
          <LoadingBlock />
        ) : (
          /* One column on a phone; the two sections sit side by side from md
             up, where stacking them left the right half of the page empty.
             items-start keeps each at its natural height — the personal
             details section is taller than the address one. */
          <form
            onSubmit={handleSubmit}
            className="space-y-4 md:space-y-0 md:grid md:grid-cols-2 md:gap-4 md:items-start"
          >
            {error && (
              <div className="flex items-start gap-2 text-sm px-3 py-2.5 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 md:col-span-2">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <section className="gemini-card p-4">
              <p className="text-sm font-bold">My Personal Data</p>
              <p className="text-xs mb-4" style={{ color: 'var(--g-text-muted)' }}>
                Details about my personal data
              </p>

              <div className="flex flex-col items-center mb-5">
                <div className="relative">
                  <div
                    className="w-20 h-20 rounded-full flex items-center justify-center text-2xl font-semibold overflow-hidden"
                    style={{ background: 'var(--g-accent-soft)', color: 'var(--g-accent)' }}
                  >
                    {photoUrl ? (
                      <img src={photoUrl} alt="Profile" className="w-full h-full object-cover" />
                    ) : (
                      initial
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handlePhotoPick}
                    disabled={uploadingPhoto}
                    className="absolute -bottom-0.5 -right-0.5 w-7 h-7 rounded-full flex items-center justify-center text-white shadow-sm"
                    style={{ background: 'var(--g-accent)' }}
                    aria-label="Upload Photo"
                  >
                    {uploadingPhoto ? <Spinner size={14} className="text-white" /> : <Camera className="w-3.5 h-3.5" />}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png"
                    className="hidden"
                    onChange={handlePhotoChange}
                  />
                </div>
                <p className="text-xs font-medium mt-2">Upload Photo</p>
                <p className="text-[11px] text-center mt-0.5" style={{ color: 'var(--g-text-muted)' }}>
                  JPEG or PNG — you choose the part to show
                </p>
                {data.photo_needs_approval && (
                  <button
                    type="button"
                    onClick={() => setRulesOpen(true)}
                    className="mt-2 inline-block rounded-2xl px-3 py-1.5 text-[11.5px] font-semibold leading-snug text-center border"
                    // Blue on purpose, as fixed colours: the app theme recolours Tailwind's blue.
                    style={{ background: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe' }}
                  >
                    New photo shows after Superadmin approval · <u className="font-bold whitespace-nowrap">Photo rules</u>
                  </button>
                )}
                <PhotoRulesSheet
                  open={rulesOpen}
                  onClose={() => setRulesOpen(false)}
                  onPick={(f) => {
                    setRulesOpen(false);
                    pickFile(f);
                  }}
                />
                {cropFile && (
                  <PhotoCropSheet
                    file={cropFile}
                    onCancel={() => setCropFile(null)}
                    onDone={(photo) => {
                      setCropFile(null);
                      void uploadPhoto(photo);
                    }}
                  />
                )}
                {data.photo_pending && (
                  <div className="mt-3 w-full max-w-xs flex items-center gap-3 rounded-2xl px-3 py-2.5 bg-amber-50 border border-amber-200">
                    {pendingUrl && <img src={pendingUrl} alt="New photo waiting for approval" className="w-12 h-12 rounded-full object-cover shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-amber-900">New photo waiting for approval</p>
                      <p className="text-[11px] text-amber-800">The Superadmin will check it; your current photo stays until then.</p>
                      <button type="button" onClick={() => void cancelPending()} className="text-[11px] font-semibold text-amber-900 underline mt-0.5">
                        Cancel request
                      </button>
                    </div>
                  </div>
                )}
                {!data.photo_pending && data.photo_rejected && (
                  <p className="mt-3 w-full max-w-xs text-[11px] rounded-2xl px-3 py-2 bg-rose-50 border border-rose-200 text-rose-800">
                    Your last new photo was not approved{data.photo_rejected.reason ? `: ${data.photo_rejected.reason}` : ''}. You can upload another one.
                  </p>
                )}
              </div>

              <div className="space-y-3">
                <Field label="First Name" icon={<UserIcon className="w-4 h-4" />}>
                  <input
                    type="text"
                    value={data.first_name}
                    onChange={update('first_name')}
                    required
                    className="profile-field-input"
                    placeholder="First Name"
                  />
                </Field>
                <Field label="Last Name (optional)" icon={<UserIcon className="w-4 h-4" />}>
                  <input
                    type="text"
                    value={data.last_name}
                    onChange={update('last_name')}
                    className="profile-field-input"
                    placeholder="Last Name"
                  />
                </Field>
                <Field label="Date of Birth" icon={<UserIcon className="w-4 h-4" />}>
                  <input
                    type="date"
                    value={data.date_of_birth || ''}
                    onChange={update('date_of_birth')}
                    className="profile-field-input"
                  />
                </Field>
                <Field label="Position" icon={<Briefcase className="w-4 h-4" />} readOnly>
                  <span className="profile-field-input profile-field-readonly">
                    {data.position || 'Not linked to an Employee record'}
                  </span>
                </Field>
                <Field label="Department" icon={<Building2 className="w-4 h-4" />} readOnly>
                  <span className="profile-field-input profile-field-readonly">
                    {data.department || 'Not linked to an Employee record'}
                  </span>
                </Field>
              </div>
            </section>

            <section className="gemini-card p-4">
              <p className="text-sm font-bold">Address</p>
              <p className="text-xs mb-4" style={{ color: 'var(--g-text-muted)' }}>
                Your current domicile
              </p>
              <div className="space-y-3">
                <Field label="Country" icon={<MapPin className="w-4 h-4" />}>
                  <input
                    type="text"
                    value={data.country || ''}
                    onChange={update('country')}
                    className="profile-field-input"
                    placeholder="Country"
                  />
                </Field>
                <Field label="State" icon={<MapPin className="w-4 h-4" />}>
                  <input
                    type="text"
                    value={data.state || ''}
                    onChange={update('state')}
                    className="profile-field-input"
                    placeholder="State / Division"
                  />
                </Field>
                <Field label="City" icon={<MapPin className="w-4 h-4" />}>
                  <input
                    type="text"
                    value={data.city || ''}
                    onChange={update('city')}
                    className="profile-field-input"
                    placeholder="City"
                  />
                </Field>
                <div>
                  <label className="text-xs mb-1 block" style={{ color: 'var(--g-text-muted)' }}>
                    Full Address
                  </label>
                  <div className="profile-field-box items-start">
                    <MapPin className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--g-accent)' }} />
                    <textarea
                      value={data.full_address || ''}
                      onChange={update('full_address')}
                      rows={3}
                      className="profile-field-input resize-none"
                      placeholder="Full Address"
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Pinned to the bottom of the screen on a phone, where the form
                is longer than the viewport and Update needs to stay in reach.
                On desktop it goes back into the flow (md:static): floating
                there, it sat on top of the form and covered the City field. */}
            <div className="fixed bottom-0 left-0 right-0 p-4 pb-[calc(1rem+var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))] bg-gradient-to-t from-white via-white/95 to-transparent md:static md:col-span-2 md:p-0 md:pt-2 md:bg-none">
              <div className="max-w-lg mx-auto md:max-w-none md:flex md:justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full md:w-auto md:px-12 py-3 rounded-full text-white text-sm font-semibold shadow-sm disabled:opacity-60 flex items-center justify-center gap-2"
                  style={{ background: 'linear-gradient(90deg, var(--g-accent, #7F00FF), var(--g-accent-hover, #6300C6))' }}
                >
                  {saving && <Spinner size={16} className="text-white" />}
                  Update
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

const Field: React.FC<{ label: string; icon: React.ReactNode; readOnly?: boolean; children: React.ReactNode }> = ({
  label,
  icon,
  children
}) => (
  <div>
    <label className="text-xs mb-1 block" style={{ color: 'var(--g-text-muted)' }}>
      {label}
    </label>
    <div className="profile-field-box">
      <span className="shrink-0" style={{ color: 'var(--g-accent)' }}>
        {icon}
      </span>
      {children}
    </div>
  </div>
);