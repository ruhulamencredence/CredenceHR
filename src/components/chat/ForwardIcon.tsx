import React from 'react';

/** Forward, drawn like WhatsApp's: a thick arrow curving to the right (not
 *  to be confused with Reply's arrow to the left). Sized by className like a lucide icon. */
export const ForwardIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinejoin="round" className={className} aria-hidden="true">
    <path d="M13.5 5.5 20.5 12l-7 6.5v-3.8c-5 0-8.2 1.4-10.5 4.8.8-5.6 4-9.6 10.5-10.4V5.5z" />
  </svg>
);
