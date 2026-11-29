/** 👋 that waves (CSS `.wave`, still under prefers-reduced-motion): the session waits for your reply. */
export function Wave(props: { title?: string; label?: string; testId?: string }) {
  return (
    <span className="wave" data-testid={props.testId} title={props.title}
      {...(props.label ? { role: 'img', 'aria-label': props.label } : { 'aria-hidden': true })}>👋</span>
  );
}
