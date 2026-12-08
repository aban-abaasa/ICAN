import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import ProductOfLink from '../ProductOfLink';
import {
  X, ShieldCheck, Briefcase, Award, GraduationCap, FolderKanban, Rocket,
  FlaskConical, Presentation, Loader2, Sparkles, MapPin, Phone, Mail,
  Users, PhoneCall, Video, MessageCircle, ExternalLink, ArrowRight, MessageSquare, FileText, Printer, Download, ChevronDown,
} from 'lucide-react';
import { fmtRelativeTime } from '../landing/relativeTime';
import { getOrCreatePortfolioGuestId } from '../../utils/portfolioGuestId';
import PortfolioChatPanel from './PortfolioChatPanel';
import PortfolioMessagesInbox from './PortfolioMessagesInbox';
import CertificateRequestModal from './CertificateRequestModal';
import { getPublicPortfolio } from '../../services/portfolioService';
import { useAuth } from '../../context/AuthContext';
import { useDirectCall } from '../../hooks/useDirectCall';
import CallDock from '../calls/CallDock';
import RatingWidget from './RatingWidget';
import ImageLightbox from '../common/ImageLightbox';

const ITEM_ICONS = {
  experience: Briefcase,
  entrepreneurship: Rocket,
  research: FlaskConical,
  achievement: Award,
  education: GraduationCap,
  project: FolderKanban,
  presentation: Presentation,
  hobby: Sparkles,
};

// Resume-style sections, in display order. Each pulls its rows from `items`
// by item_type; `achievement`/`project` share one catch-all section so older
// data (created before entrepreneurship/research/presentation existed)
// still has somewhere to land.
const SECTION_ACCENT = { work: 'amber', research: 'teal', education: 'fuchsia', achievements: 'orange', presentations: 'indigo', hobbies: 'rose' };
const SECTION_PREFERENCE = { work: 'showExperience', research: 'showResearch', education: 'showEducation', achievements: 'showAchievements', presentations: 'showPresentations', hobbies: 'showHobbies' };
const SECTIONS = [
  { key: 'achievements', title: 'Achievements & Projects', types: ['achievement', 'project'] },
  { key: 'work', title: 'Technical Experience & Entrepreneurship', types: ['experience', 'entrepreneurship'] },
  { key: 'research', title: 'Research & Innovation', types: ['research'] },
  { key: 'education', title: 'Education', types: ['education'] },
  { key: 'presentations', title: 'Presentations & Competitions', types: ['presentation'] },
  { key: 'hobbies', title: 'Hobbies & Interests', types: ['hobby'] },
];

function formatMonthYear(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

function formatDateRange(item) {
  const start = formatMonthYear(item.start_date);
  if (!start) return '';
  const end = item.end_date ? formatMonthYear(item.end_date) : 'Present';
  return `${start} – ${end}`;
}

function DescriptionBlock({ text }) {
  if (!text) return null;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    return (
      <ul className="mt-2 space-y-1.5 text-sm text-slate-400 leading-relaxed">
        {lines.map((line, i) => (
          <li key={i} className="flex gap-2">
            <span className="mt-[0.55rem] w-1 h-1 rounded-full bg-[rgb(var(--rz-rgb))] flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{line}</span>
          </li>
        ))}
      </ul>
    );
  }
  return <p className="text-sm text-slate-400 mt-2 leading-relaxed break-words">{text}</p>;
}

// One read-only "Update" card on the public resume page — the owner's own
// active (non-expired, public-visibility) status posts only. Tapping an
// image opens it fullscreen via ImageLightbox (see onOpenImage); video
// keeps its own native controls instead.
function StatusCard({ status, onOpenImage }) {
  const hasMedia = Boolean(status.media_url && String(status.media_url).trim());
  const kind = !hasMedia ? 'text' : status.media_type === 'video' ? 'video' : 'image';

  return (
    <div className="relative w-32 h-56 shrink-0 snap-start rounded-xl overflow-hidden border border-[color:rgb(var(--rz-rgb)/0.30)] bg-slate-900">
      {kind === 'video' && (
        <video src={status.media_url} className="w-full h-full object-cover" muted playsInline preload="none" controls />
      )}
      {kind === 'image' && (
        <img
          src={status.media_url}
          alt={status.caption || 'Update'}
          className="w-full h-full object-cover cursor-pointer"
          loading="lazy"
          onClick={() => onOpenImage?.(status.media_url, status.caption || 'Update')}
        />
      )}
      {kind === 'text' && (
        <div
          style={{ backgroundColor: status.background_color || '#6366f1' }}
          className="w-full h-full flex items-center justify-center p-4"
        >
          {status.caption ? (
            <p className="text-white text-center text-sm font-medium line-clamp-4">{status.caption}</p>
          ) : (
            <MessageSquare className="w-6 h-6 text-white/70" />
          )}
        </div>
      )}
      <div className="absolute inset-x-0 top-0 flex items-center gap-1.5 p-2 bg-gradient-to-b from-black/60 to-transparent pointer-events-none">
        <span className="text-[10px] text-white/90 font-semibold">{fmtRelativeTime(status.created_at)}</span>
      </div>
      {kind !== 'text' && status.caption && (
        <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/70 to-transparent pointer-events-none">
          <p className="text-[11px] text-white line-clamp-2">{status.caption}</p>
        </div>
      )}
    </div>
  );
}

function SectionHeading({ children, count }) {
  return (
    <summary className="rz-section-title pp-cv-summary">
      <h2 className="rz-serif text-lg font-bold text-white">{children}</h2>
      {count !== undefined && <span className="pp-cv-count">{count}</span>}
      <ChevronDown className="pp-cv-chevron" aria-hidden="true" />
    </summary>
  );
}

function StaticSectionHeading({ children }) {
  return <div className="rz-section-title"><h2 className="rz-serif text-lg font-bold text-white">{children}</h2></div>;
}

function ContactPill({ icon: Icon, href, children }) {
  const cls = 'inline-flex items-center gap-2 min-h-[40px] max-w-full px-3.5 py-1.5 rounded-full border border-[color:rgb(var(--rz-rgb)/0.30)] bg-[rgb(var(--rz-rgb))]/[0.06] text-sm text-slate-300 break-all';
  const inner = (<><Icon className="w-4 h-4 text-[color:rgb(var(--rz-rgb))] flex-shrink-0" /><span className="min-w-0">{children}</span></>);
  return href
    ? <a href={href} className={`${cls} hover:border-[color:rgb(var(--rz-rgb)/0.70)] hover:text-white transition-colors`}>{inner}</a>
    : <span className={cls}>{inner}</span>;
}

function AchievementCard({ item }) {
  const dateRange = formatDateRange(item);
  return (
    <article className="pp-achievement-card pp-avoid-break">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="pp-achievement-label"><Award className="w-3.5 h-3.5" /> Achievement</span>
        {dateRange && <span className="pp-achievement-date">{dateRange}</span>}
      </div>
      <h3 className="rz-serif text-lg font-bold text-white leading-snug break-words">{item.title}</h3>
      {item.org_name && <p className="pp-achievement-org">{item.org_name}</p>}
      <DescriptionBlock text={item.description} />
    </article>
  );
}

function HobbyCard({ item }) {
  return (
    <article className="pp-hobby-card pp-avoid-break">
      <h3 className="rz-serif text-base font-bold text-white leading-snug break-words">
        <Sparkles className="inline-block w-4 h-4 mr-2 text-[color:rgb(var(--rz-rgb))]" aria-hidden="true" />
        {item.title}
      </h3>
      {item.org_name && <p className="pp-achievement-org">{item.org_name}</p>}
      <DescriptionBlock text={item.description} />
    </article>
  );
}

function TimelineList({ items }) {
  return (
    <ol className="rz-timeline">
      {items.map((item) => {
        const dateRange = formatDateRange(item);
        return (
          <li key={item.id} className="pp-avoid-break">
            {dateRange && <p className="text-[0.7rem] font-semibold tracking-wider uppercase text-[color:var(--rz-gold-text)]">{dateRange}</p>}
            <h3 className="rz-serif text-lg font-bold text-white leading-snug break-words">{item.title}</h3>
            {item.org_name && <p className="text-sm text-slate-300 break-words">{item.org_name}</p>}
            {item.source === 'cmms' && (
              <span className="rz-badge mt-1.5 text-blue-300 bg-blue-500/10 border border-blue-500/30">Auto · CMMS</span>
            )}
            <DescriptionBlock text={item.description} />
          </li>
        );
      })}
    </ol>
  );
}

function pdfSafeText(value) {
  return String(value ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2022/g, '-');
}

function normalizePortfolioSkills(value) {
  const skills = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return skills.map((skill) => String(skill || '').trim()).filter(Boolean);
}

async function downloadPortfolioResumePdf({ data, links }) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 18;
  const contentWidth = pageWidth - margin * 2;
  const bottom = pageHeight - 17;
  const preferences = data.portfolio?.preferences || {};
  const skills = normalizePortfolioSkills(data.portfolio?.skills);
  let y = 20;

  const ensureRoom = (height) => {
    if (y + height > bottom) {
      pdf.addPage();
      y = 20;
    }
  };

  const wrap = (value, width, font = 'normal', size = 10) => {
    const text = pdfSafeText(value).trim();
    if (!text) return [];
    pdf.setFont('helvetica', font);
    pdf.setFontSize(size);
    return text.split('\n').flatMap((paragraph) => pdf.splitTextToSize(paragraph, width));
  };

  const writeLines = (lines, { x = margin, width = contentWidth, font = 'normal', size = 10, color = [55, 65, 81], lineHeight = 4.6, gapAfter = 0 } = {}) => {
    if (!lines.length) return;
    pdf.setFont('helvetica', font);
    pdf.setFontSize(size);
    pdf.setTextColor(...color);
    lines.forEach((line) => {
      ensureRoom(lineHeight);
      pdf.text(line, x, y, { maxWidth: width });
      y += lineHeight;
    });
    y += gapAfter;
  };

  const addParagraph = (value, options = {}) => {
    const lines = wrap(value, options.width || contentWidth, options.font || 'normal', options.size || 10);
    writeLines(lines, options);
  };

  const addSection = (title) => {
    ensureRoom(14);
    y += 3;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12);
    pdf.setTextColor(31, 41, 55);
    pdf.text(pdfSafeText(title), margin, y);
    y += 2.5;
    pdf.setDrawColor(79, 174, 214);
    pdf.setLineWidth(0.6);
    pdf.line(margin, y, pageWidth - margin, y);
    pdf.setLineWidth(0.2);
    y += 6;
  };

  const addEntry = (item, { achievement = false } = {}) => {
    const titleLines = wrap(item.title || 'Untitled entry', contentWidth - (achievement ? 8 : 0), 'bold', 11.5);
    const meta = [formatDateRange(item), item.org_name].filter(Boolean).join(' | ');
    const metaLines = wrap(meta, contentWidth - (achievement ? 8 : 0), 'normal', 8.5);
    const descriptionLines = wrap(item.description, contentWidth - (achievement ? 8 : 0), 'normal', 9.5);
    const cardHeight = 5 + (achievement ? 4 : 0) + titleLines.length * 5.2 + metaLines.length * 4.1 + descriptionLines.length * 4.4 + 4;
    const textX = margin + (achievement ? 5 : 0);
    const textWidth = contentWidth - (achievement ? 8 : 0);

    if (achievement && cardHeight <= bottom - 20) {
      ensureRoom(cardHeight + 2);
      const cardTop = y - 3.2;
      pdf.setFillColor(246, 249, 252);
      pdf.setDrawColor(213, 225, 234);
      pdf.roundedRect(margin, cardTop, contentWidth, cardHeight, 2, 2, 'FD');
      pdf.setFillColor(41, 166, 199);
      pdf.roundedRect(margin, cardTop, 1.5, cardHeight, 0.7, 0.7, 'F');
    } else {
      ensureRoom(11);
      pdf.setFillColor(41, 166, 199);
      pdf.circle(margin + 1, y - 1.2, 0.8, 'F');
    }

    if (achievement) writeLines(['ACHIEVEMENT'], { x: textX, width: textWidth, font: 'bold', size: 7, color: [20, 125, 157], lineHeight: 4 });
    writeLines(titleLines, { x: textX, width: textWidth, font: 'bold', size: 11.5, color: [28, 39, 54], lineHeight: 5.2 });
    writeLines(metaLines, { x: textX, width: textWidth, font: 'normal', size: 8.5, color: achievement ? [20, 125, 157] : [103, 83, 37], lineHeight: 4.1 });
    writeLines(descriptionLines, { x: textX, width: textWidth, font: 'normal', size: 9.5, color: [75, 85, 99], lineHeight: 4.4 });
    y += achievement ? 5 : 2.5;
  };

  const name = pdfSafeText(data.profile.full_name || 'Curriculum Vitae');
  const headline = pdfSafeText(data.portfolio?.headline || '');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8);
  pdf.setTextColor(31, 150, 190);
  pdf.text('ICANERA  /  CURRICULUM VITAE', margin, y);
  y += 9;
  pdf.setFontSize(23);
  pdf.setTextColor(25, 37, 52);
  const nameLines = pdf.splitTextToSize(name, contentWidth);
  nameLines.forEach((line) => { pdf.text(line, margin, y); y += 9; });
  if (headline) addParagraph(headline, { size: 10.5, color: [71, 85, 105], lineHeight: 5.2, gapAfter: 1 });

  const contact = [
    preferences.showLocation === false ? '' : data.portfolio?.location,
    preferences.showPhone === false ? '' : data.portfolio?.phone,
    preferences.showEmail === false ? '' : data.portfolio?.contact_email,
  ].filter(Boolean).join('  |  ');
  if (contact) addParagraph(contact, { size: 9, color: [71, 85, 105], lineHeight: 4.5, gapAfter: 1 });
  if (links.length) addParagraph(links.map((link) => `${link.label}: ${link.url}`).join('  |  '), { size: 8.5, color: [71, 85, 105], lineHeight: 4.3, gapAfter: 1 });
  y += 2;
  pdf.setDrawColor(41, 166, 199);
  pdf.setLineWidth(0.9);
  pdf.line(margin, y, pageWidth - margin, y);
  pdf.setLineWidth(0.2);
  y += 5;

  if (data.portfolio?.summary && preferences.showSummary !== false) {
    addSection('Professional Summary');
    addParagraph(data.portfolio.summary, { size: 9.8, color: [55, 65, 81], lineHeight: 4.8, gapAfter: 1 });
  }
  if (skills.length && preferences.showSkills !== false) {
    addSection('Skills and Competencies');
    addParagraph(skills.join('  |  '), { size: 9.5, color: [55, 65, 81], lineHeight: 4.8, gapAfter: 1 });
  }

  const itemsByType = (data.items || []).reduce((grouped, item) => {
    (grouped[item.item_type] ||= []).push(item);
    return grouped;
  }, {});
  const itemSections = [
    { preference: 'showExperience', title: 'Experience and Entrepreneurship', types: ['experience', 'entrepreneurship'] },
    { preference: 'showResearch', title: 'Research and Innovation', types: ['research'] },
    { preference: 'showEducation', title: 'Education and Training', types: ['education'] },
    { preference: 'showPresentations', title: 'Presentations and Competitions', types: ['presentation'] },
    { preference: 'showHobbies', title: 'Hobbies and Interests', types: ['hobby'] },
  ];

  if (preferences.showAchievements !== false) {
    const achievements = itemsByType.achievement || [];
    const projects = itemsByType.project || [];
    if (achievements.length) {
      addSection('Achievements and Awards');
      achievements.forEach((item) => addEntry(item, { achievement: true }));
    }
    if (projects.length) {
      addSection('Projects');
      projects.forEach((item) => addEntry(item));
    }
  }

  itemSections.forEach((section) => {
    if (preferences[section.preference] === false) return;
    const entries = section.types.flatMap((type) => itemsByType[type] || []);
    if (!entries.length) return;
    addSection(section.title);
    entries.forEach((item) => addEntry(item));
  });

  if (data.references?.length && preferences.showReferences !== false) {
    addSection('References');
    data.references.forEach((reference) => {
      const lines = [reference.name, [reference.title, reference.organization].filter(Boolean).join(' | '), reference.email, reference.phone].filter(Boolean);
      addParagraph(lines.join('\n'), { size: 9.2, color: [55, 65, 81], lineHeight: 4.6, gapAfter: 2 });
    });
  }

  const pageCount = pdf.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    pdf.setPage(page);
    pdf.setDrawColor(220, 226, 232);
    pdf.line(margin, pageHeight - 13, pageWidth - margin, pageHeight - 13);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(32, 142, 177);
    pdf.textWithLink('Powered by IcanEra', margin, pageHeight - 7, { url: `https://icanera.space/portfolio/${encodeURIComponent(data.profile.handle || '')}` });
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(107, 114, 128);
    pdf.text(`${page} / ${pageCount}`, pageWidth - margin, pageHeight - 7, { align: 'right' });
  }

  const filename = (data.profile.full_name || 'icanera-cv').trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'icanera-cv';
  pdf.setProperties({ title: `${name} - Curriculum Vitae`, author: 'IcanEra', subject: `Public CV for ${name}` });
  pdf.save(`${filename}-cv.pdf`);
}

/**
 * Read-only public resume/portfolio page.
 * - As a real unauthenticated URL: App.jsx renders this when the path is
 *   /portfolio/<handle>, reading the handle from window.location.
 * - In-app: rendered as an overlay with a `handle` prop + `onClose`, e.g.
 *   from the Professionals directory or the "Preview" button in the My
 *   Resume tab.
 */
export default function PublicPortfolioPage({ handle: handleProp, onClose }) {
  const { user, profile: viewerProfile, signInWithGoogle } = useAuth();
  const [data, setData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [pdfDownloadError, setPdfDownloadError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [guestName, setGuestName] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const [avatarLoadFailed, setAvatarLoadFailed] = useState(false);

  const handle = handleProp || window.location.pathname.replace(/^\/portfolio\//, '').replace(/\/$/, '');

  const load = async () => {
    setIsLoading(true);
    setNotFound(false);
    try {
      const result = await getPublicPortfolio(handle);
      if (!result) {
        setNotFound(true);
      } else {
        setData(result);
      }
    } catch (err) {
      console.error('Error loading public portfolio:', err);
      setNotFound(true);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle]);

  useEffect(() => {
    setAvatarLoadFailed(false);
  }, [data?.profile?.avatar_url]);

  // Lets a visitor ring the professional straight from their public page,
  // reusing the same `community:<authId>` room convention ChatWidget's
  // Community tab already dials into for 1:1 calls — the professional
  // answers on whatever device already has the app open.
  const guestId = useMemo(() => getOrCreatePortfolioGuestId(), []);
  const viewerId = user?.id || guestId;
  const viewerName = viewerProfile?.full_name || guestName.trim() || 'A visitor from your portfolio';
  const call = useDirectCall({ roomId: `portfolio-visitor:${viewerId}`, selfId: viewerId, selfName: viewerName });
  const [showChat, setShowChat] = useState(false);
  const [showCertificateRequest, setShowCertificateRequest] = useState(false);

  const isOwnProfile = Boolean(user?.id && data?.profile?.id && user.id === data.profile.id);

  // "Create your own IcanEra portfolio" — signed-in visitors jump straight to
  // their own My Resume tab (instantly if the app shell is already mounted
  // around us, e.g. the overlay usage; otherwise via a one-time flag the
  // main app's mount effect picks up after the page reloads). Signed-out
  // visitors go straight to Google -- the fastest path for a casual "I want
  // one too" click, no form to fill in first -- and land on My Resume the
  // same way once their account exists via the same flag, which survives
  // the OAuth redirect round-trip in sessionStorage. Falls back to the
  // plain sign-up form only if Google sign-in couldn't even be started.
  const startOwnPortfolio = async () => {
    try { window.sessionStorage.setItem('ican_pending_start_tab', 'resume'); } catch (_) { /* storage unavailable */ }
    if (!user) {
      try {
        await signInWithGoogle();
      } catch (_) {
        window.location.href = '/?auth=signup';
      }
      return;
    }
    if (onClose) {
      onClose();
      window.dispatchEvent(new CustomEvent('ican-open-resume-tab'));
    } else {
      window.location.href = '/';
    }
  };

  // Overlay chrome (close button, fixed positioning) only applies when a
  // caller gives us a way to close — the in-app preview/directory usages.
  // The real /portfolio/<handle> route (main.jsx) passes `handle` with no
  // `onClose` and should render as a plain full page.
  const isOverlay = Boolean(onClose);

  const itemsByType = useMemo(() => {
    const map = {};
    for (const item of data?.items || []) {
      (map[item.item_type] = map[item.item_type] || []).push(item);
    }
    return map;
  }, [data?.items]);

  const portfolioSkills = useMemo(() => normalizePortfolioSkills(data?.portfolio?.skills), [data?.portfolio?.skills]);

  const contactLine = data?.portfolio
    ? [
      data.portfolio.preferences?.showLocation === false ? null : data.portfolio.location,
      data.portfolio.preferences?.showPhone === false ? null : data.portfolio.phone,
      data.portfolio.preferences?.showEmail === false ? null : data.portfolio.contact_email,
    ].filter(Boolean)
    : [];

  const links = useMemo(() => {
    const raw = data?.portfolio?.links;
    if (!raw || typeof raw !== 'object' || data?.portfolio?.preferences?.showLinks === false) return [];
    return Object.entries(raw)
      .filter(([, url]) => typeof url === 'string' && url.trim())
      .map(([label, url]) => {
        const trimmed = url.trim();
        return { label, url: /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}` };
      });
  }, [data?.portfolio?.links, data?.portfolio?.preferences?.showLinks]);

  const downloadResume = async () => {
    if (!data || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    setPdfDownloadError('');
    try {
      await downloadPortfolioResumePdf({ data, links });
    } catch (error) {
      console.error('Could not download portfolio PDF:', error);
      setPdfDownloadError('The CV PDF could not be created. Please try again.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const firstName = data?.profile?.full_name?.split(' ')[0] || 'them';

  const content = (
    <div className="rz pp-page relative min-h-[100dvh] text-slate-200 overflow-hidden">
      {/* Overlay chrome — slim sticky bar so the close button is always reachable */}
      {isOverlay && (
        <div className="pp-noprint sticky top-0 z-30 flex items-center justify-between gap-3 px-4 pb-2.5 pt-[calc(0.65rem+env(safe-area-inset-top))] pp-bar">
          <p className="rz-eyebrow">IcanEra · Resume</p>
          <button onClick={onClose} className="icn-page-close" aria-label="Close resume"><X /></button>
        </div>
      )}

      <div className="relative w-full max-w-6xl 2xl:max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-5 pb-10 sm:pt-10 sm:pb-14">
        {isLoading && (
          <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
            <Loader2 className="w-6 h-6 animate-spin text-[color:rgb(var(--rz-rgb))]" />
            <p className="rz-serif text-[color:var(--rz-gold-text)]">Loading resume…</p>
          </div>
        )}

        {!isLoading && notFound && (
          <div className="text-center py-24 animate-fadeIn">
            <Users className="w-10 h-10 mx-auto mb-4 text-[color:rgb(var(--rz-rgb)/0.70)]" />
            <p className="rz-serif text-2xl font-bold mb-2 text-white">Profile not found</p>
            <p className="text-slate-400 text-sm">This IcanEra resume link isn't available or was made private.</p>
          </div>
        )}

        {!isLoading && data && (
          <>
            {/* Masthead */}
            <header className="rz-card animate-fadeInDown">
              <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 sm:gap-6 text-center sm:text-left">
                <div className="flex-shrink-0 rz-ring">
                  {data.profile.avatar_url && !avatarLoadFailed ? (
                    <img
                      src={data.profile.avatar_url}
                      alt={data.profile.full_name}
                      className="w-28 h-28 sm:w-32 sm:h-32 rounded-full object-cover border-2 border-[color:rgb(var(--rz-rgb)/0.70)] shadow-xl cursor-pointer"
                      onError={() => setAvatarLoadFailed(true)}
                      onClick={() => setLightbox({ src: data.profile.avatar_url, alt: data.profile.full_name })}
                    />
                  ) : (
                    <div className="rz-serif w-28 h-28 sm:w-32 sm:h-32 rounded-full flex items-center justify-center text-4xl font-bold text-[color:var(--rz-on)] bg-gradient-to-br from-[var(--rz-gold-text)] to-[rgb(var(--rz-rgb-2))] shadow-xl">
                      {(data.profile.full_name || 'U').charAt(0).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="rz-eyebrow">Curriculum Vitae</p>
                  <h1 className="rz-serif rz-gradient-text text-3xl sm:text-4xl font-bold text-white leading-tight break-words mt-0.5">
                    {data.profile.full_name}
                  </h1>
                  <div className="mt-2 flex flex-wrap items-center justify-center sm:justify-start gap-2">
                    <span className="text-sm font-medium text-[color:rgb(var(--rz-rgb))]">@{data.profile.handle}</span>
                    {data.profile.is_verified ? (
                      <span className="rz-badge text-emerald-300 bg-emerald-500/10 border border-emerald-500/30">
                        <ShieldCheck className="w-3.5 h-3.5" /> Verified
                      </span>
                    ) : (
                      <span className="rz-badge text-slate-400 bg-slate-500/10 border border-slate-500/25">
                        <ShieldCheck className="w-3.5 h-3.5" /> Not yet verified
                      </span>
                    )}
                  </div>
                  {data.portfolio?.headline && (
                    <p className="mt-3 text-base text-slate-300 leading-relaxed break-words">{data.portfolio.headline}</p>
                  )}
                </div>
              </div>

              {(contactLine.length > 0 || links.length > 0) && <div className="rz-rule" />}

              {contactLine.length > 0 && (
                <div className="flex flex-wrap justify-center sm:justify-start gap-2">
                  {data.portfolio.location && data.portfolio.preferences?.showLocation !== false && <ContactPill icon={MapPin}>{data.portfolio.location}</ContactPill>}
                  {data.portfolio.phone && data.portfolio.preferences?.showPhone !== false && <ContactPill icon={Phone} href={`tel:${data.portfolio.phone.replace(/\s+/g, '')}`}>{data.portfolio.phone}</ContactPill>}
                  {data.portfolio.contact_email && data.portfolio.preferences?.showEmail !== false && <ContactPill icon={Mail} href={`mailto:${data.portfolio.contact_email}`}>{data.portfolio.contact_email}</ContactPill>}
                </div>
              )}

              {/* Links — LinkedIn, personal site, GitHub, anything the owner added */}
              {links.length > 0 && (
                <div className={`flex flex-wrap justify-center sm:justify-start gap-2 ${contactLine.length > 0 ? 'mt-2' : ''}`}>
                  {links.map((link) => (
                    <a
                      key={link.label}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rz-btn rz-btn-ghost rz-btn-sm"
                    >
                      <ExternalLink className="w-3.5 h-3.5" /> {link.label}
                    </a>
                  ))}
                </div>
              )}

              <div className="pp-noprint mt-4 flex flex-wrap items-center justify-center sm:justify-end gap-2">
                <button onClick={downloadResume} disabled={isDownloadingPdf} className="rz-btn rz-btn-primary rz-btn-sm disabled:opacity-60" aria-live="polite">
                  {isDownloadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  {isDownloadingPdf ? 'Preparing CV…' : 'Download CV as PDF'}
                </button>
                <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-[color:var(--rz-gold-text)] transition-colors min-h-[36px] px-2">
                  <Printer className="w-3.5 h-3.5" /> Print
                </button>
              </div>
              {pdfDownloadError && <p className="pp-noprint mt-2 text-right text-xs text-red-400" role="alert">{pdfDownloadError}</p>}
            </header>

            <div className="mt-6 space-y-5">

            {/* Owner's own live Updates (24h status posts) — scoped server-side
                to this profile's user_id, and RLS further restricts a
                non-owner viewer to visibility='public' rows only, so this can
                only ever show updates that belong to this profile's owner.
                When the owner is looking at their own page, their direct-
                message inbox (PortfolioMessagesInbox — same component used
                in the dashboard's My Resume tab) sits alongside it in the
                same row, so they don't have to leave this page to see
                messages visitors have sent them here. */}
            {(data.statuses?.length > 0 || isOwnProfile) && (
              <section
                data-accent="rose"
                className={`pp-noprint animate-fadeInUp ${isOwnProfile ? 'grid grid-cols-1 sm:grid-cols-2 gap-4 items-start' : ''}`}
                style={{ animationDelay: '0.07s', animationFillMode: 'backwards' }}
              >
                {data.statuses?.length > 0 && (
                  <div>
                    <StaticSectionHeading>Recent Updates</StaticSectionHeading>
                    <div className="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory">
                      {data.statuses.map((status) => (
                        <StatusCard key={status.id} status={status} onOpenImage={(src, alt) => setLightbox({ src, alt })} />
                      ))}
                    </div>
                  </div>
                )}
                {isOwnProfile && <div className="rz-dark"><PortfolioMessagesInbox userId={data.profile.id} /></div>}
              </section>
            )}

            {/* Get in touch — call / message / certificate request. Lets a
                client reach this professional directly from their resume page. */}
            {!isOwnProfile && (
              <section
                data-accent="emerald"
                className="pp-noprint rz-card animate-fadeIn w-full max-w-4xl mx-auto"
                style={{ animationDelay: '0.08s', animationFillMode: 'backwards' }}
              >
                {call.callState === 'idle' ? (
                  <>
                    <div className="rz-section-title !mb-3"><h2 className="rz-serif text-lg font-bold text-white">Get in touch</h2></div>
                    {!user && (
                      <div className="mb-3">
                        <label className="rz-label" htmlFor="pp-guest-name">Your name</label>
                        <input
                          id="pp-guest-name"
                          value={guestName}
                          onChange={(e) => setGuestName(e.target.value)}
                          placeholder="So they know who is calling or writing"
                          className="rz-input"
                        />
                      </div>
                    )}
                    <button onClick={() => setShowChat(true)} className="rz-btn rz-btn-primary w-full">
                      <MessageCircle className="w-4 h-4" /> Message {firstName}
                    </button>
                    <div className="grid grid-cols-3 gap-2 mt-2">
                      <button onClick={() => call.startCall(false, viewerName, `community:${data.profile.id}`)} className="rz-btn rz-btn-ghost rz-btn-sm !flex-col !gap-1 !py-2 !h-auto">
                        <PhoneCall className="w-4 h-4" /> <span>Call</span>
                      </button>
                      <button onClick={() => call.startCall(true, viewerName, `community:${data.profile.id}`)} className="rz-btn rz-btn-ghost rz-btn-sm !flex-col !gap-1 !py-2 !h-auto">
                        <Video className="w-4 h-4" /> <span>Video</span>
                      </button>
                      <button onClick={() => setShowCertificateRequest(true)} className="rz-btn rz-btn-ghost rz-btn-sm !flex-col !gap-1 !py-2 !h-auto">
                        <FileText className="w-4 h-4" /> <span>Certificate</span>
                      </button>
                    </div>
                    <p className="rz-hint mt-3">
                      Calls connect only while {firstName === 'them' ? 'they have' : `${firstName} has`} IcanEra open — if there's no answer, send a message instead.
                    </p>
                  </>
                ) : (
                  <div className="rz-dark"><CallDock call={call} dark tint="indigo" /></div>
                )}
              </section>
            )}

            {showChat && !isOwnProfile && (
              <PortfolioChatPanel
                ownerUserId={data.profile.id}
                ownerName={data.profile.full_name}
                guestId={guestId}
                guestName={guestName}
                onGuestNameChange={setGuestName}
                onClose={() => setShowChat(false)}
              />
            )}

            {showCertificateRequest && !isOwnProfile && (
              <CertificateRequestModal
                ownerUserId={data.profile.id}
                ownerName={data.profile.full_name}
                guestId={guestId}
                guestName={guestName}
                onGuestNameChange={setGuestName}
                onClose={() => setShowCertificateRequest(false)}
              />
            )}

            {data.portfolio?.summary && data.portfolio.preferences?.showSummary !== false && (
              <details open data-accent="sky" className="pp-cv-section animate-fadeInUp" style={{ animationDelay: '0.1s', animationFillMode: 'backwards' }}>
                <SectionHeading>Professional Summary</SectionHeading>
                <div className="pp-cv-section-content">
                  <p className="text-slate-300 leading-relaxed whitespace-pre-wrap break-words">{data.portfolio.summary}</p>
                </div>
              </details>
            )}

            {portfolioSkills.length > 0 && data.portfolio.preferences?.showSkills !== false && (
              <details open data-accent="violet" className="pp-cv-section animate-fadeInUp" style={{ animationDelay: '0.2s', animationFillMode: 'backwards' }}>
                <SectionHeading>Skills &amp; Competencies</SectionHeading>
                <div className="pp-cv-section-content">
                  <div className="flex flex-wrap gap-2">
                    {portfolioSkills.map((skill) => (
                      <span key={skill} className="rz-chip">{skill}</span>
                    ))}
                  </div>
                </div>
              </details>
            )}

            {!portfolioSkills.length && isOwnProfile && data.portfolio?.preferences?.showSkills !== false && (data.items.length > 0 || data.portfolio?.summary) && (
              <section className="pp-noprint rz-card" data-accent="violet">
                <div className="rz-section-title"><h2 className="rz-serif text-lg font-bold text-white">Skills &amp; Competencies</h2></div>
                <p className="text-sm text-slate-400">No skills are listed yet. Add them in your My Resume profile to show this section here.</p>
                <button onClick={startOwnPortfolio} className="rz-btn rz-btn-ghost rz-btn-sm mt-3">Edit resume skills</button>
              </section>
            )}

            {data.items.length === 0 && !data.portfolio?.summary && !portfolioSkills.length && (
              <div className="rz-card rz-empty animate-fadeIn">
                <FileText className="w-8 h-8 mx-auto text-[color:rgb(var(--rz-rgb)/0.70)]" />
                <p className="rz-serif">Resume coming soon</p>
                <p className="text-sm">{data.profile.full_name} hasn't added their resume details yet — check back soon.</p>
              </div>
            )}

            {SECTIONS.map((section, sIdx) => {
              if (data.portfolio?.preferences?.[SECTION_PREFERENCE[section.key]] === false) return null;
              const sectionItems = section.types.flatMap((t) => itemsByType[t] || []);
              if (sectionItems.length === 0) return null;
              const achievementItems = section.key === 'achievements' ? (itemsByType.achievement || []) : [];
              const projectItems = section.key === 'achievements' ? (itemsByType.project || []) : [];
              const cmmsItems = section.key === 'work' ? sectionItems.filter((item) => item.source === 'cmms') : [];
              const nonCmmsItems = section.key === 'work' ? sectionItems.filter((item) => item.source !== 'cmms') : sectionItems;
              const sectionTitle = section.key !== 'achievements'
                ? section.title
                : achievementItems.length && projectItems.length
                  ? 'Achievements & Projects'
                  : achievementItems.length
                    ? 'Achievements'
                    : 'Projects';
              return (
                <details
                  key={section.key}
                  open
                  data-accent={SECTION_ACCENT[section.key]}
                  className="pp-cv-section animate-fadeInUp"
                  style={{ animationDelay: `${0.3 + sIdx * 0.05}s`, animationFillMode: 'backwards' }}
                >
                  <SectionHeading count={sectionItems.length}>{sectionTitle}</SectionHeading>
                  <div className="pp-cv-section-content">
                    {section.key === 'achievements' ? (
                      <div className="space-y-5">
                        {achievementItems.length > 0 && (
                          <div>
                            <h3 className="pp-cv-subheading">Achievements &amp; Awards</h3>
                            <div className="pp-achievement-grid">
                              {achievementItems.map((item) => <AchievementCard key={item.id} item={item} />)}
                            </div>
                          </div>
                        )}
                        {projectItems.length > 0 && (
                          <div>
                            {achievementItems.length > 0 && <h3 className="pp-cv-subheading">Projects</h3>}
                            <ol className="rz-timeline">
                              {projectItems.map((item) => {
                                const dateRange = formatDateRange(item);
                                return (
                                  <li key={item.id} className="pp-avoid-break">
                                    {dateRange && <p className="text-[0.7rem] font-semibold tracking-wider uppercase text-[color:var(--rz-gold-text)]">{dateRange}</p>}
                                    <h3 className="rz-serif text-lg font-bold text-white leading-snug break-words">{item.title}</h3>
                                    {item.org_name && <p className="text-sm text-slate-300 break-words">{item.org_name}</p>}
                                    <DescriptionBlock text={item.description} />
                                  </li>
                                );
                              })}
                            </ol>
                          </div>
                        )}
                      </div>
                    ) : section.key === 'hobbies' ? (
                      <div className="pp-hobby-grid">
                        {sectionItems.map((item) => <HobbyCard key={item.id} item={item} />)}
                      </div>
                    ) : section.key === 'work' ? (
                      <div>
                        {nonCmmsItems.length > 0 && <TimelineList items={nonCmmsItems} />}
                        {cmmsItems.length > 0 && (
                          <details className="pp-cv-auto-group">
                            <summary className="rz-section-title pp-cv-summary pp-cv-auto-summary">
                              <h3>Auto-tracked from CMMS</h3>
                              <span className="pp-cv-count">{cmmsItems.length}</span>
                              <ChevronDown className="pp-cv-chevron" aria-hidden="true" />
                            </summary>
                            <div className="pp-cv-section-content">
                              <TimelineList items={cmmsItems} />
                            </div>
                          </details>
                        )}
                      </div>
                    ) : (
                      <TimelineList items={sectionItems} />
                    )}
                  </div>
                </details>
              );
            })}

            {!itemsByType.hobby?.length && isOwnProfile && data.portfolio?.preferences?.showHobbies !== false && (
              <section className="pp-noprint rz-card" data-accent="rose">
                <div className="rz-section-title"><h2 className="rz-serif text-lg font-bold text-white">Hobbies &amp; Interests</h2></div>
                <p className="text-sm text-slate-400">Add hobbies from the Hobbies tab in My Resume to include them in your public CV.</p>
              </section>
            )}

            {data.references?.length > 0 && data.portfolio?.preferences?.showReferences !== false && (
              <details open data-accent="emerald" className="pp-cv-section animate-fadeInUp" style={{ animationDelay: '0.55s', animationFillMode: 'backwards' }}>
                <SectionHeading count={data.references.length}>References</SectionHeading>
                <div className="pp-cv-section-content">
                  <div className="grid sm:grid-cols-2 gap-3">
                    {data.references.map((ref) => (
                      <div key={ref.id} className="pp-avoid-break p-4 rounded-xl bg-[rgb(var(--rz-rgb))]/[0.05] border border-[color:rgb(var(--rz-rgb)/0.25)]">
                        <h3 className="rz-serif text-base font-bold text-white leading-snug break-words">{ref.name}</h3>
                        {(ref.title || ref.organization) && (
                          <p className="text-sm text-[color:var(--rz-gold-text)] mt-0.5 break-words">{[ref.title, ref.organization].filter(Boolean).join(' — ')}</p>
                        )}
                        <div className="mt-2 space-y-1 text-sm text-slate-400">
                          {ref.email && <a href={`mailto:${ref.email}`} className="flex items-center gap-1.5 hover:text-white break-all"><Mail className="w-3.5 h-3.5 text-[color:rgb(var(--rz-rgb))] flex-shrink-0" />{ref.email}</a>}
                          {ref.phone && <a href={`tel:${ref.phone.replace(/\s+/g, '')}`} className="flex items-center gap-1.5 hover:text-white"><Phone className="w-3.5 h-3.5 text-[color:rgb(var(--rz-rgb))] flex-shrink-0" />{ref.phone}</a>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            )}

            <div className="pp-noprint rz-dark animate-fadeInUp" style={{ animationDelay: '0.6s', animationFillMode: 'backwards' }}>
              <RatingWidget
                rateeUserId={data.profile.id}
                ratingSummary={data.ratingSummary}
                ratings={data.ratings}
                onRated={load}
              />
            </div>

            {/* Recommend IcanEra — invite the visitor to build the same page */}
            {!isOwnProfile && (
              <section
                className="pp-noprint rz-card text-center animate-fadeIn"
                style={{ animationDelay: '0.65s', animationFillMode: 'backwards' }}
              >
                <p className="rz-eyebrow">IcanEra</p>
                <p className="rz-serif text-xl font-bold text-white mt-1">Build a resume like this one</p>
                <p className="text-sm text-slate-400 mt-1 mb-4">Free, shareable, and ready in minutes.</p>
                <button onClick={startOwnPortfolio} className="rz-btn rz-btn-primary">
                  Create your own <ArrowRight className="w-4 h-4" />
                </button>
              </section>
            )}
            </div>

            <footer className="mt-10 text-center">
              <div className="rz-rule" />
              <p className="text-xs text-slate-500">Powered by <span className="rz-serif font-bold text-[color:var(--rz-gold-text)]">IcanEra</span> · <ProductOfLink /></p>
            </footer>
          </>
        )}
      </div>
      {lightbox && <ImageLightbox src={lightbox.src} alt={lightbox.alt} onClose={() => setLightbox(null)} />}
    </div>
  );

  if (!isOverlay) return content;

  return createPortal(<div className="fixed inset-0 z-50 overflow-y-auto">{content}</div>, document.body);
}
