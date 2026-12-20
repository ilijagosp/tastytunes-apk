import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Breath, frameDelta } from "@/components/display/clock";
import libraryStage from "./assets/library-stage.png";
import libraryRoom from "./assets/library-room.png";

const stageWidth = 1672;
const stageHeight = 941;
const artworkSize = 656;
const needleRest = -53;
const needleTicks = [
  [-20, -44],
  [-10, -29],
  [-7, -20],
  [-5, -10],
  [-3, 0],
  [-1, 12],
  [0, 19],
  [1, 28],
  [3, 44],
] as const;
const meter = { x: 1206, y: 505, width: 180, height: 82 };
const rim = "M 1 5 L 178 1 L 178 76 L 1 81 Z";

// Corners of the paper face in the approved image, clockwise from top left.
const corners = [
  { x: 273, y: 78 },
  { x: 897, y: 95 },
  { x: 958, y: 695 },
  { x: 307, y: 726 },
] as const;

// Size the average edges of the perspective view for a 30 cm square on a
// 65-inch 16:9 screen. CSS inches and the TV's logical density are unrelated.
const screenWidthCm = (65 * 2.54 * 16) / Math.hypot(16, 9);
const sleeveEdge = (stageWidth * 30) / screenWidthCm;
const sleeveScaleX = sleeveEdge / ((897 - 273 + 958 - 307) / 2);
const sleeveScaleY = sleeveEdge / ((726 - 78 + 695 - 95) / 2);

// The same photographed sleeve, stand and meter from the approved plate,
// placed on the wider room view as separate layers.
const sleeveSilhouette =
  "M 270 79 Q 269 75 275 76 L 897 92 Q 900 92 900 96 L 960 695 " +
  "Q 960 697 956 698 L 899 701 Q 909 728 919 767 Q 923 782 915 787 " +
  "Q 899 794 878 783 L 859 773 Q 836 757 798 753 Q 744 746 660 750 " +
  "Q 551 752 505 774 Q 490 788 482 802 Q 475 812 453 815 Q 430 817 420 805 " +
  "Q 416 801 414 786 Q 409 765 399 761 Q 384 752 371 775 Q 361 785 347 773 " +
  "Q 341 769 346 754 L 355 727 L 305 728 Z";
const meterSilhouette =
  "M 1120 474 Q 1120 470 1127 470 L 1343 466 L 1406 475 Q 1416 475 1416 487 " +
  "L 1416 639 Q 1415 649 1406 650 L 1391 651 L 1389 661 Q 1387 666 1379 666 " +
  "L 1363 666 Q 1357 665 1356 657 L 1221 662 Q 1218 670 1208 671 L 1171 670 " +
  "Q 1160 668 1158 655 L 1144 650 Q 1120 641 1120 635 Z";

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

// Follow the walnut cradle's two curved supports and the visible paper lip.
const sleeveMask =
  "M 273 78 L 897 95 L 958 695 L 899 698 " +
  "C 891 678 880 662 863 662 C 853 661 845 664 840 670 " +
  "C 834 677 839 689 825 697 Q 815 704 800 705 L 515 718 " +
  "C 505 718 502 709 500 696 Q 500 685 481 682 " +
  "C 466 675 454 680 448 697 L 440 719 L 307 726 Z";

function angleForVu(vu: number): number {
  // The ticks on the photographed dial are spaced unevenly.
  for (let i = 1; i < needleTicks.length; i++) {
    const [upper, end] = needleTicks[i];
    if (vu > upper) continue;
    const [lower, start] = needleTicks[i - 1];
    return start + ((vu - lower) / (upper - lower)) * (end - start);
  }
  return 44;
}

function drawNeedle(ctx: CanvasRenderingContext2D, aperture: Path2D, angle: number): void {
  ctx.clearRect(0, 0, meter.width, meter.height);
  ctx.save();
  ctx.clip(aperture);
  ctx.translate(89, 111);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.fillStyle = "#322015";
  ctx.shadowColor = "#46251666";
  ctx.shadowBlur = 1.4;
  ctx.shadowOffsetX = 1.2;
  ctx.beginPath();
  ctx.moveTo(-1.35, 0);
  ctx.lineTo(-0.38, -89);
  ctx.lineTo(0.42, -89);
  ctx.lineTo(1.35, 0);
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
        <img className="tv-library-plate" src={libraryRoom} alt="" />
        <div
          className="tv-library-layers"
          aria-hidden="true"
          ref={layers}
          style={{ width: stageWidth, height: stageHeight }}
        >
          <div className="tv-library-sleeve-shadow" />
          <div className="tv-library-meter-shadow" />
          <div className="tv-library-meter-light" />
          <div
            className="tv-library-object"
            style={{ transform: `translate(302px, 267px) scale(${sleeveScaleX}, ${sleeveScaleY})` }}
          >
            <img
              className="tv-library-plate"
              src={libraryStage}
              alt=""
              style={{ clipPath: `path("${sleeveSilhouette}")` }}
            />
            {artwork && artwork === decoded && (
              <div className="tv-library-artwork" style={{ clipPath: `path("${sleeveMask}")` }}>
                <img src={artwork} style={artStyle} alt="" />
              </div>
            )}
          </div>
          <div
            className="tv-library-object"
            style={{ transform: "translate(125px, 173px) scale(0.8)" }}
          >
            <img
              className="tv-library-plate"
              src={libraryStage}
              alt=""
              style={{ clipPath: `path("${meterSilhouette}")` }}
            />
            <canvas
              className="tv-library-meter"
              ref={dial}
              width={meter.width * 2}
              height={meter.height * 2}
              style={{ left: meter.x, top: meter.y, width: meter.width, height: meter.height }}
            />
          </div>
        </div>
        <div className="tv-library-caption">{caption}</div>
      </div>
    </div>
  );
}
