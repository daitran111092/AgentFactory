import { t } from '@af/shared';
import { useEffect, useRef } from 'react';

interface Props { visible: boolean }

/**
 * Lottie "cat" animation at the tail of the chat scroll — shown while Claude
 * is working so the user knows something is happening even before the first
 * token arrives. Hidden the moment the session leaves running/waiting.
 *
 * lottie-web and the animation JSON are dynamic-imported inside the effect so
 * jsdom test environments (which import ChatView but never render visible=true)
 * never touch code that requires a real canvas.
 */
export function RunningIndicator({ visible }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible || !boxRef.current) return;
    const container = boxRef.current;
    let anim: { destroy: () => void } | null = null;
    let disposed = false;
    (async () => {
      const [{ default: lottie }, { default: aiAnim }] = await Promise.all([
        import('lottie-web'),
        import('../assets/ai-animation.json'),
      ]);
      if (disposed) return;
      anim = lottie.loadAnimation({
        container, renderer: 'svg', loop: true, autoplay: true, animationData: aiAnim,
      });
    })().catch(() => { /* ignore load errors in non-browser envs */ });
    return () => { disposed = true; anim?.destroy(); };
  }, [visible]);

  if (!visible) return null;
  return (
    <div className="running-indicator" data-testid="running-indicator" aria-label={t('session.claudeRunning')}>
      <div ref={boxRef} className="running-lottie" />
    </div>
  );
}
