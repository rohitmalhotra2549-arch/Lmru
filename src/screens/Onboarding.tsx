import { useState } from 'react';
import { BellRing, Brain, ShieldCheck, Sparkles } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Button, DemoNotice } from '../components/ui';

const SLIDES = [
  {
    icon: <Sparkles size={38} />,
    title: 'Capture anything, instantly',
    body: 'Notes, photos, voice memos and links — save a thought in seconds and find it again months later.',
  },
  {
    icon: <BellRing size={38} />,
    title: 'Reminders that respect timing',
    body: 'Attach a reminder to any memory. One-time or repeating — LMRU brings it back when it matters.',
  },
  {
    icon: <Brain size={38} />,
    title: 'Ask your memories',
    body: 'Search with plain words: “when is the dentist?” AI memory retrieval arrives in a later phase — for now, local search powers the experience.',
  },
  {
    icon: <ShieldCheck size={38} />,
    title: 'Private by design',
    body: 'This build runs fully on your device. No account server, no tracking, no sync — cloud sync with Supabase comes later.',
  },
];

export default function Onboarding() {
  const { completeOnboarding } = useApp();
  const [index, setIndex] = useState(0);
  const slide = SLIDES[index];
  const last = index === SLIDES.length - 1;

  return (
    <div className="screen">
      <div className="onboarding-slide">
        <div className="ob-icon">{slide.icon}</div>
        <h2>{slide.title}</h2>
        <p>{slide.body}</p>
        {index === 2 && (
          <DemoNotice>
            AI retrieval is not connected in this build. The Ask screen uses local keyword search and is
            labelled as demo.
          </DemoNotice>
        )}
      </div>
      <div style={{ padding: '0 24px 32px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div className="dots">
          {SLIDES.map((_, i) => (
            <span key={i} className={i === index ? 'active' : ''} />
          ))}
        </div>
        <Button onClick={() => (last ? completeOnboarding() : setIndex(index + 1))}>
          {last ? 'Get started' : 'Continue'}
        </Button>
        {!last && (
          <Button variant="ghost" onClick={completeOnboarding}>
            Skip
          </Button>
        )}
      </div>
    </div>
  );
}
