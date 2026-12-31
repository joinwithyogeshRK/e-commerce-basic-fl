/**
 * ATLASCO wordmark.
 *
 * An original mark drawn for this store: a sheared "A" cut from two angular
 * strokes with the crossbar knocked out, set against the name in condensed
 * caps. The shear angle (14°) is reused by the hero rules and the offer flags,
 * so the geometry reads as one family rather than a logo bolted onto a theme.
 */
export default function Wordmark({
  text,
  className = '',
}: {
  /** The letters to draw. Comes from Settings via whichever page renders it. */
  text: string;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 196 28"
      role="img"
      aria-label={text}
      className={className}
      fill="none"
    >
      {/* Mark: sheared A */}
      <g fill="currentColor">
        <path d="M14.6 0h7.2l10.4 28h-7.8l-1.9-5.6H10.1l-2 5.6H0L14.6 0Zm.3 16.6h5.6L18 8.9l-3.1 7.7Z" />
        {/* Counter-stroke: the diagonal that turns the A into a forward slash */}
        <path d="M24.4 0h7.4l-4.2 11.4h-7.4L24.4 0Z" opacity=".55" />
      </g>

      {/* Wordmark */}
      <text
        x="42"
        y="21.5"
        fill="currentColor"
        style={{
          font: '700 23px var(--font-condensed), "Arial Narrow", sans-serif',
          letterSpacing: '0.1em',
        }}
      >
        {text}
      </text>
    </svg>
  );
}
