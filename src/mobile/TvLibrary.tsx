import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Breath, frameDelta } from "@/components/display/clock";
import libraryStand from "./assets/library-stand.webp";
import libraryStage from "./assets/library-stage.png";

const stageWidth = 1672;
const stageHeight = 941;
const artworkSize = 360;
const stand = { x: 377, y: 600, width: 533, height: 165 };
const needleRest = -58;
const needleTicks = [
  [-20, -49],
  [-10, -33],
  [-7, -17],
  [-5, 1],
  [-3, 18],
  [-1, 32],
  [0, 42],
  [1, 49],
  [3, 56],
] as const;
const meter = { x: 1086, y: 576, width: 151, height: 69 };
const rim = "M 3 5 L 144 2 L 145 63 L 3 66 Z";

// Corners of the paper face in the approved image, clockwise from top left.
// The projected width and height are about 30 cm on a 65-inch 16:9 TV.
const corners = [
  { x: 449, y: 310 },
  { x: 795, y: 316 },
  { x: 828, y: 656 },
  { x: 472, y: 673 },
] as const;

function artworkPerspective(): string {
  const [a, b, c, d] = corners;
  const dx1 = b.x - c.x;
  const dy1 = b.y - c.y;
  const dx2 = d.x - c.x;
  const dy2 = d.y - c.y;
  const dx = a.x - b.x + c.x - d.x;
  const dy = a.y - b.y + c.y - d.y;
  const determinant = dx1 * dy2 - dx2 * dy1;
  const gx = (dx * dy2 - dx2 * dy) / determinant;
  const gy = (dx1 * dy - dx * dy1) / determinant;
  return `matrix3d(${[
    (b.x - a.x + gx * b.x) / artworkSize,
    (b.y - a.y + gx * b.y) / artworkSize,
    0,
    gx / artworkSize,
    (d.x - a.x + gy * d.x) / artworkSize,
    (d.y - a.y + gy * d.y) / artworkSize,
    0,
    gy / artworkSize,
    0,
    0,
    1,
    0,
    a.x,
    a.y,
    0,
    1,
  ].join(",")})`;
}

const artStyle = {
  width: artworkSize,
  height: artworkSize,
  transform: artworkPerspective(),
};

const sleeveMask = `path("M ${corners.map(({ x, y }) => `${x} ${y}`).join(" L ")} Z")`;

function angleForVu(vu: number): number {
  // The ticks on the photographed dial are spaced unevenly.
  for (let i = 1; i < needleTicks.length; i++) {
    const [upper, end] = needleTicks[i];
    if (vu > upper) continue;
    const [lower, start] = needleTicks[i - 1];
    return start + ((vu - lower) / (upper - lower)) * (end - start);
  }
  return needleTicks[needleTicks.length - 1][1];
}

function drawNeedle(ctx: CanvasRenderingContext2D, aperture: Path2D, angle: number): void {
  ctx.clearRect(0, 0, meter.width, meter.height);
  ctx.save();
  ctx.clip(aperture);
  ctx.translate(65, 70);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.fillStyle = "#322015";
  ctx.shadowColor = "#46251666";
  ctx.shadowBlur = 1.4;
  ctx.shadowOffsetX = 1.2;
  ctx.beginPath();
  ctx.moveTo(-0.9, 0);
  ctx.lineTo(-0.3, -55);
  ctx.lineTo(0.32, -55);
  ctx.lineTo(0.9, 0);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function useMeter(canvasRef: RefObject<HTMLCanvasElement | null>, playing: boolean): void {
  const paintedAngle = useRef(needleRest);

  useEffect(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;
    const ctx = context;
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    const aperture = new Path2D(rim);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const needle = new Breath(0.1, 0.24, paintedAngle.current);
    let frame = 0;
    let lastFrame = 0;
    let phraseEnds = 0;
    let nextPulse = 0;
    let floor = -15;
    let target = needleRest;

    function paint(angle: number): void {
      paintedAngle.current = angle;
      drawNeedle(ctx, aperture, angle);
    }

    function draw(now: number): void {
      if (playing && now >= nextPulse) {
        // Shift between quieter and busier phrases. Vary each pulse within
        // the phrase and give the strongest pulses a small accent.
        if (now >= phraseEnds) {
          floor = -16 + Math.random() * 6.5;
          phraseEnds = now + 1800 + Math.random() * 3500;
        }
        const pulse = Math.random();
        const vu = Math.min(0, floor + 8 * pulse + (pulse > 0.92 ? 4 : 0));
        target = angleForVu(vu);
        nextPulse = now + 190 + Math.random() * 300;
      }

      const dt = lastFrame ? frameDelta((now - lastFrame) / 1000) : 1 / 60;
      lastFrame = now;
      const angle = needle.step(target, dt);
      if (!playing && Math.abs(angle - needleRest) < 0.2) {
        frame = 0;
        needle.snap(needleRest);
        paint(needleRest);
        return;
      }
      if (Math.abs(angle - paintedAngle.current) > 0.08) paint(angle);
      frame = requestAnimationFrame(draw);
    }

    function syncMotion(): void {
      cancelAnimationFrame(frame);
      frame = 0;
      lastFrame = 0;
      phraseEnds = 0;
      nextPulse = 0;
      target = needleRest;
      if (document.hidden || motion.matches) {
        needle.snap(needleRest);
        paint(needleRest);
      } else if (playing || needle.value !== needleRest) {
        frame = requestAnimationFrame(draw);
      }
    }

    paint(needle.value);
    syncMotion();
    document.addEventListener("visibilitychange", syncMotion);
    motion.addEventListener("change", syncMotion);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", syncMotion);
      motion.removeEventListener("change", syncMotion);
    };
  }, [canvasRef, playing]);
}

interface Props {
  caption: ReactNode;
  artwork: string | null;
  playing: boolean;
}

export default function TvLibrary({ caption, artwork, playing }: Props): React.JSX.Element {
  const frame = useRef<HTMLDivElement>(null);
  const layers = useRef<HTMLDivElement>(null);
  const dial = useRef<HTMLCanvasElement>(null);
  const [decoded, setDecoded] = useState<string | null>(null);
  useMeter(dial, playing);

  useEffect(() => {
    if (!artwork) return;
    const image = new Image();
    let active = true;
    image.src = artwork;
    void image.decode().then(
      () => {
        if (active) setDecoded(artwork);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [artwork]);

  useLayoutEffect(() => {
    const stage = frame.current;
    const plane = layers.current;
    if (!stage || !plane) return;
    const resize = (): void => {
      plane.style.transform = `scale(${stage.getBoundingClientRect().width / stageWidth})`;
    };
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="tv-library-stage">
      <div className="tv-library-frame" ref={frame}>
        <img className="tv-library-plate" src={libraryStage} alt="" />
        <div
          className="tv-library-layers"
          aria-hidden="true"
          ref={layers}
          style={{ width: stageWidth, height: stageHeight }}
        >
          <div
            className="tv-library-stand"
            style={{ left: stand.x, top: stand.y, width: stand.width, height: stand.height }}
          >
            <img
              src={libraryStand}
              alt=""
              style={{ left: -stand.x, top: -stand.y, width: stageWidth, height: stageHeight }}
            />
          </div>
          {artwork && artwork === decoded && (
            <div className="tv-library-artwork" style={{ clipPath: sleeveMask }}>
              <img src={artwork} style={artStyle} alt="" />
            </div>
          )}
          <canvas
            className="tv-library-meter"
            ref={dial}
            width={meter.width * 2}
            height={meter.height * 2}
            style={{ left: meter.x, top: meter.y, width: meter.width, height: meter.height }}
          />
        </div>
        <div className="tv-library-caption">{caption}</div>
      </div>
    </div>
  );
}
