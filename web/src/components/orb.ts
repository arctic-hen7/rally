// A rotating glass sphere in dark space, wrapped in iridescent particles that pass in front of
// and behind it. The microphone swells the particle shell and the agent's voice lights the glass,
// so both sides of a conversation show at once. Adapted from Friday's orb.

export type OrbState = 'connecting' | 'listening' | 'working' | 'muted' | 'ending';

type Look = {
    brightness: number;
    spin: number;
    energy: number;
    contract: number;
    mono: number;
    glow: number;
};

const looks: Record<OrbState, Look> = {
    connecting: { brightness: 0.72, spin: 0.55, energy: 0.14, contract: 0.04, mono: 0.18, glow: 0.4 },
    listening: { brightness: 0.96, spin: 0.13, energy: 0.1, contract: 0, mono: 0, glow: 0.5 },
    working: { brightness: 0.9, spin: 1.15, energy: 0.5, contract: 0.16, mono: 0.05, glow: 0.55 },
    muted: { brightness: 0.7, spin: 0.08, energy: 0.06, contract: 0.03, mono: 0.65, glow: 0.3 },
    ending: { brightness: 0.6, spin: 0.5, energy: 0.2, contract: 0.22, mono: 0.3, glow: 0.3 },
};

type RGB = [number, number, number];
const stops: [number, RGB][] = [
    [0, [59, 91, 255]],
    [0.28, [54, 226, 255]],
    [0.5, [123, 208, 255]],
    [0.66, [155, 107, 255]],
    [0.84, [255, 91, 208]],
    [1, [59, 91, 255]],
];
const glowColour: RGB = [106, 123, 255];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// The palette as a 256-step lookup, cyclic so hue flows seamlessly around the sphere
const palette = new Float32Array(256 * 3);
for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let j = 0;
    while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
    const [p0, c0] = stops[j],
        [p1, c1] = stops[j + 1];
    const k = clamp((t - p0) / (p1 - p0), 0, 1);
    for (let c = 0; c < 3; c++) palette[i * 3 + c] = lerp(c0[c], c1[c], k);
}

type Particle = { x: number; y: number; z: number; size: number; alpha: number; colour: string };

export class Orb {
    private readonly ctx: CanvasRenderingContext2D;
    private sheen = document.createElement('canvas');
    private readonly points: Float32Array;
    private readonly phase: Float32Array;
    private readonly particles: Particle[];
    private look: Look = { ...looks.connecting };
    private target: Look = looks.connecting;
    private mic = 0;
    private voice = 0;
    private micSmooth = 0;
    private voiceSmooth = 0;
    private angle = [-0.32, 0, 0];
    private readonly seed = Math.random() * 100;
    private readonly started = performance.now();
    private last = this.started;
    private frame = 0;
    private width = 1;
    private height = 1;
    private dpr = 1;
    private readonly resizer: ResizeObserver;

    constructor(
        private readonly canvas: HTMLCanvasElement,
        private readonly still = false,
        count = 720,
    ) {
        this.ctx = canvas.getContext('2d')!;
        this.points = new Float32Array(count * 3);
        this.phase = new Float32Array(count);
        // A Fibonacci lattice spreads the particles evenly over the sphere
        const golden = Math.PI * (3 - Math.sqrt(5));
        for (let i = 0; i < count; i++) {
            const y = 1 - (i / (count - 1)) * 2;
            const r = Math.sqrt(1 - y * y);
            this.points.set([Math.cos(golden * i) * r, y, Math.sin(golden * i) * r], i * 3);
            this.phase[i] = Math.random() * Math.PI * 2;
        }
        this.particles = Array.from({ length: count }, () => ({
            x: 0,
            y: 0,
            z: 0,
            size: 0,
            alpha: 0,
            colour: '',
        }));
        this.resizer = new ResizeObserver(() => this.resize());
        this.resizer.observe(canvas);
        this.resize();
    }

    set state(state: OrbState) {
        this.target = looks[state];
    }

    // Both levels run from 0 to 1
    levels(mic: number, voice: number) {
        this.mic = clamp(mic, 0, 1);
        this.voice = clamp(voice, 0, 1);
    }

    start() {
        const tick = (now: number) => {
            this.step(now);
            this.frame = this.still ? 0 : requestAnimationFrame(tick);
        };
        this.frame = requestAnimationFrame(tick);
    }

    destroy() {
        cancelAnimationFrame(this.frame);
        this.resizer.disconnect();
    }

    private resize() {
        const rect = this.canvas.getBoundingClientRect();
        this.dpr = Math.min(devicePixelRatio || 1, 2);
        this.width = Math.max(1, rect.width);
        this.height = Math.max(1, rect.height);
        this.canvas.width = this.sheen.width = Math.round(this.width * this.dpr);
        this.canvas.height = this.sheen.height = Math.round(this.height * this.dpr);
        if (this.still) this.step(this.last);
    }

    private step(now: number) {
        const dt = Math.min(0.05, (now - this.last) / 1000);
        this.last = now;
        const time = (now - this.started) / 1000;
        const k = 1 - Math.pow(0.001, dt);
        const look = this.look;
        for (const key of Object.keys(look) as (keyof Look)[])
            look[key] = lerp(look[key], this.target[key], k);
        const smoothing = 1 - Math.pow(0.002, dt);
        this.micSmooth = lerp(this.micSmooth, this.mic, smoothing);
        this.voiceSmooth = lerp(this.voiceSmooth, this.voice, smoothing);
        const energy = clamp(look.energy + this.micSmooth * 0.9 + this.voiceSmooth * 0.3, 0, 1.3);
        // Incommensurate sine drivers give an organic tumble that never quite repeats
        const spin = (look.spin + energy * 0.4) * 1.8;
        const s = this.seed;
        const dx = Math.sin(time * 0.19 + s * 1.7) + 0.6 * Math.sin(time * 0.073 + s * 2.3);
        const dy = Math.sin(time * 0.11 + s * 0.7);
        const dz = Math.sin(time * 0.151 + s * 1.1) + 0.6 * Math.sin(time * 0.061 + s * 3.1);
        this.angle[0] += dt * (spin * 0.39 * dx + 0.41 * dx);
        this.angle[1] += dt * (spin * (1 + 0.39 * dy) + 0.36 * dy);
        this.angle[2] += dt * (spin * 0.33 * dz + 0.26 * dz);
        this.draw(time, energy);
    }

    private draw(time: number, energy: number) {
        const { ctx, dpr, look } = this;
        const cx = (this.width / 2) * dpr,
            cy = (this.height / 2) * dpr;
        const breath = Math.sin(time * 1.5) * 0.018 + Math.sin(time * 0.7) * 0.01;
        const R =
            Math.min(this.width, this.height) *
            0.3 *
            dpr *
            (1 + breath + this.micSmooth * 0.12 + energy * 0.03);
        // The agent's voice lights the glass from within
        const glass = look.brightness * (1 + this.voiceSmooth * 0.6);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        const [gr, gg, gb] = glowColour;
        const glow = look.glow * (0.55 + this.micSmooth * 0.3 + this.voiceSmooth * 0.5);
        const halo = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 2.3);
        halo.addColorStop(0, `rgba(${gr},${gg},${gb},${glow * 0.5})`);
        halo.addColorStop(0.5, `rgba(${gr},${gg},${gb},${glow * 0.14})`);
        halo.addColorStop(1, `rgba(${gr},${gg},${gb},0)`);
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = halo;
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        const [ax, ay, az] = this.angle;
        const [cX, sX, cY, sY, cZ, sZ] = [
            Math.cos(ax),
            Math.sin(ax),
            Math.cos(ay),
            Math.sin(ay),
            Math.cos(az),
            Math.sin(az),
        ];
        const light = [-0.5, -0.62, 0.6].map((v) => v / Math.hypot(-0.5, -0.62, 0.6));
        const shell = R * (1 - look.contract);
        this.particles.forEach((p, i) => {
            const [x, y, z] = this.points.subarray(i * 3, i * 3 + 3);
            // Rotate about y, then x, then z
            const x1 = x * cY + z * sY,
                z1 = -x * sY + z * cY;
            const y2 = y * cX - z1 * sX,
                z2 = y * sX + z1 * cX;
            const x3 = x1 * cZ - y2 * sZ,
                y3 = x1 * sZ + y2 * cZ;
            const depth = (z2 + 1) / 2;
            const diffuse = clamp(x3 * light[0] + y3 * light[1] + z2 * light[2], 0, 1);
            const fresnel = Math.pow(1 - clamp(z2, 0, 1), 3);
            const hue = x3 * 0.7 + y3 * 0.45 + fresnel * 0.6 + time * 0.02;
            const at = (((hue - Math.floor(hue)) * 255) | 0) * 3;
            const shade = (0.22 + diffuse * 0.7 + fresnel * 0.55) * look.brightness;
            const rgb = [palette[at], palette[at + 1], palette[at + 2]].map((c) => {
                const lit = c * shade;
                return lerp(
                    lit,
                    (palette[at] * 0.3 + palette[at + 1] * 0.59 + palette[at + 2] * 0.11) * shade,
                    look.mono,
                );
            });
            // Speech ripples through the shell from top to bottom
            const ripple = Math.sin(time * 5 - y3 * 5.2 + this.phase[i] * 0.6);
            const breathe = Math.sin(time * 2.2 + this.phase[i]) * 0.5 + 0.5;
            const swell =
                1 +
                breathe * look.energy * 0.07 +
                (0.5 + 0.5 * ripple) * (this.micSmooth * 0.34 + look.energy * 0.05);
            p.x = cx + x3 * shell * swell;
            p.y = cy + y3 * shell * swell;
            p.z = z2;
            // Particles keep a visible size on screen, however small the orb is drawn
            p.size =
                Math.max(R * (0.004 + depth * 0.0095), dpr * (0.3 + depth * 0.5)) *
                (1 + this.micSmooth * 0.3);
            p.alpha = clamp((0.08 + depth * 0.92) * (0.5 + fresnel * 0.5), 0, 1);
            p.colour = `rgb(${rgb.map((c) => clamp(c, 0, 255) | 0).join(',')})`;
        });

        const dots = (front: boolean, dim: number) => {
            for (const p of this.particles) {
                if (p.z >= 0 !== front) continue;
                ctx.globalAlpha = p.alpha * dim;
                ctx.fillStyle = p.colour;
                ctx.beginPath();
                ctx.arc(p.x, p.y, Math.max(0.4, p.size * (front ? 1 : 0.85)), 0, 6.2832);
                ctx.fill();
            }
        };
        dots(false, 0.5);

        // The dark glass core, lit from the top left
        const coreR = R * 0.9;
        const core = ctx.createRadialGradient(
            cx - coreR * 0.32,
            cy - coreR * 0.4,
            coreR * 0.05,
            cx,
            cy,
            coreR,
        );
        const lift = Math.min(1, this.voiceSmooth * 0.5);
        core.addColorStop(0, `rgba(${40 + lift * 40},${43 + lift * 46},${54 + lift * 70},0.96)`);
        core.addColorStop(0.45, `rgba(${20 + lift * 18},${21 + lift * 22},${28 + lift * 40},0.97)`);
        core.addColorStop(0.82, 'rgba(9,9,13,0.98)');
        core.addColorStop(1, 'rgba(6,6,9,0.7)');
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(cx, cy, coreR, 0, 6.2832);
        ctx.fill();

        // An iridescent oil-slick sheen around the rim: a conic spectrum masked to a thin band
        const sc = this.sheen.getContext('2d')!;
        sc.setTransform(1, 0, 0, 1, 0, 0);
        sc.clearRect(0, 0, this.sheen.width, this.sheen.height);
        sc.globalCompositeOperation = 'source-over';
        const spectrum = sc.createConicGradient(az + ay * 0.5, cx, cy);
        for (let i = 0; i <= 24; i++) {
            const at = ((((i / 24 + time * 0.03) % 1) * 255) | 0) * 3;
            spectrum.addColorStop(
                i / 24,
                `rgb(${palette[at] | 0},${palette[at + 1] | 0},${palette[at + 2] | 0})`,
            );
        }
        sc.fillStyle = spectrum;
        sc.beginPath();
        sc.arc(cx, cy, coreR, 0, 6.2832);
        sc.fill();
        sc.globalCompositeOperation = 'destination-in';
        const band = sc.createRadialGradient(cx, cy, coreR * 0.5, cx, cy, coreR);
        band.addColorStop(0, 'rgba(0,0,0,0)');
        band.addColorStop(0.7, 'rgba(0,0,0,0.05)');
        band.addColorStop(0.92, 'rgba(0,0,0,0.7)');
        band.addColorStop(0.99, 'rgba(0,0,0,0.98)');
        band.addColorStop(1, 'rgba(0,0,0,0.2)');
        sc.fillStyle = band;
        sc.fill();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = clamp((0.33 + this.voiceSmooth * 0.4) * glass * (1 - look.mono * 0.7), 0, 1);
        ctx.drawImage(this.sheen, 0, 0);

        dots(true, 1);

        // A cool white specular highlight
        const hx = cx - coreR * 0.34,
            hy = cy - coreR * 0.42;
        const spec = ctx.createRadialGradient(hx, hy, 1, hx, hy, coreR * 0.55);
        spec.addColorStop(0, `rgba(255,255,255,${0.5 * clamp(glass, 0, 1.4)})`);
        spec.addColorStop(0.4, `rgba(220,230,255,${0.12 * clamp(glass, 0, 1.4)})`);
        spec.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalAlpha = 1;
        ctx.fillStyle = spec;
        ctx.beginPath();
        ctx.arc(hx, hy, coreR * 0.55, 0, 6.2832);
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
    }
}
