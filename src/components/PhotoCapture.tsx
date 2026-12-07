"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, api } from "@/lib/client";
import { IconCamera } from "@/components/icons";
import { enqueue, offlineSupported } from "@/lib/offline-queue";

/**
 * Take-a-photo control for cleaners and handymen.
 *
 * On a phone the button opens a camera inside the app that stays open: press
 * the shutter as many times as there are things to photograph, then Done. The
 * phone's own camera, which is what the button used to open, hands back one
 * picture and closes, so a room that needed five photos was five round trips.
 * It is still there as the fallback, for when the browser has no camera
 * access or the person declines it.
 *
 * Pictures are downscaled and re-encoded in the
 * browser before upload: a modern phone camera produces 4–12MB per shot, and
 * the people using this are often standing in a rural property on one bar of
 * signal. ~300KB uploads in a couple of seconds; 8MB frequently doesn't finish.
 *
 * A picture from the gallery is never shown, or even opened, at its full
 * size except for the moment it is being shrunk, and only one is shrunk at a
 * time. A current phone photo is 24 megapixels, close to 100MB once opened.
 * Thirty picked together used to put six of them on screen as previews and
 * open three more to shrink, about a gigabyte, at which point a phone's
 * browser closes the page and reloads it with nothing uploaded.
 */

export type UploadedPhoto = { id: string; url: string };

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.82;
/**
 * How many photos are shrunk and sent at once. A hundred picked from the
 * gallery in one go would otherwise all be decoded together, which is more
 * memory than a phone will give a web page.
 */
const MAX_PARALLEL_UPLOADS = 3;
/** Thumbnails shown before the rest are folded behind "Show all". */
const THUMBNAILS_SHOWN = 12;
/** Uploads in flight that get a tile; the rest are a count. */
const PENDING_SHOWN = 6;
/** Longest edge of the small picture shown while a photo uploads. */
const THUMB_EDGE = 160;

type Prepared = {
  file: File;
  width: number | null;
  height: number | null;
  /** A small copy for the tile, made while the picture was open anyway. */
  thumbUrl: string | null;
};

type PendingUpload = {
  key: string;
  file: File;
  /** Shrunk and ready to send; kept so a retry does not open the original again. */
  prepared?: Prepared;
  status: "waiting" | "uploading" | "failed";
  error?: string;
};

export function PhotoCapture({
  value,
  onChange,
  label = "Take a photo",
  max = 6,
  disabled = false,
  hint,
  queueTarget,
}: {
  /** Photo URLs already attached. */
  value: string[];
  onChange: (urls: string[]) => void;
  label?: string;
  max?: number;
  disabled?: boolean;
  hint?: string;
  /**
   * Where a photo should land once it eventually uploads. Supplying this lets
   * a failed upload survive the tab closing — without it, retry is in-memory
   * only.
   */
  queueTarget?: { kind: "checklist-item"; taskId: string; itemId: string };
}) {
  const cameraInputId = useId();
  const libraryInputId = useId();
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const [viewing, setViewing] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [leftOut, setLeftOut] = useState(0);

  const remaining = max - value.length - pending.length;

  const upload = useCallback(
    async (key: string, file: File, ready?: Prepared) => {
      // Shrinking never fails: at worst it hands back the original.
      const prepared = ready ?? (await downscale(file));
      setPending((current) =>
        current.map((item) => (item.key === key ? { ...item, prepared } : item)),
      );

      try {
        const form = new FormData();
        form.append("file", prepared.file);
        if (prepared.width) form.append("width", String(prepared.width));
        if (prepared.height) form.append("height", String(prepared.height));

        const result = await api<UploadedPhoto>("/api/media", {
          method: "POST",
          body: form,
        });

        if (prepared.thumbUrl) URL.revokeObjectURL(prepared.thumbUrl);
        setPending((current) => current.filter((item) => item.key !== key));
        // Read the latest value at call time, and record this one straight
        // away: several uploads can land together, before the parent has
        // re-rendered with the first, and each must build on the one before.
        const next = [...valueRef.current, result.url];
        valueRef.current = next;
        onChange(next);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upload failed";

        // Park it on the device so closing the tab doesn't lose the photo.
        // Only possible when we know where it should end up, and only worth
        // doing when the request never arrived: a photo the server turned
        // down would be turned down again every time the queue retried it,
        // while the screen said it was waiting for signal.
        let parked = false;
        if (queueTarget && offlineSupported() && !(error instanceof ApiError)) {
          try {
            await enqueue({
              blob: prepared.file,
              filename: prepared.file.name,
              width: prepared.width,
              height: prepared.height,
              target: queueTarget,
            });
            parked = true;
          } catch {
            // Falls through to the in-memory retry below.
          }
        }

        if (parked && prepared.thumbUrl) URL.revokeObjectURL(prepared.thumbUrl);
        setPending((current) =>
          parked
            ? current.filter((item) => item.key !== key)
            : current.map((item) =>
                item.key === key ? { ...item, status: "failed", error: message } : item,
              ),
        );
        if (parked) setQueuedCount((n) => n + 1);
      }
    },
    [onChange, queueTarget],
  );

  // Keeps concurrent uploads from clobbering each other's additions.
  const valueRef = useRef(value);
  valueRef.current = value;

  // Photos wait their turn here and go up a few at a time.
  const waiting = useRef<{ key: string; file: File; prepared?: Prepared }[]>([]);
  const active = useRef(0);
  const uploadRef = useRef(upload);
  uploadRef.current = upload;

  const pump = useCallback(() => {
    while (active.current < MAX_PARALLEL_UPLOADS && waiting.current.length) {
      const next = waiting.current.shift()!;
      active.current += 1;
      setPending((current) =>
        current.map((item) =>
          item.key === next.key ? { ...item, status: "uploading", error: undefined } : item,
        ),
      );
      // upload() deals with its own failures, so this always settles.
      void uploadRef.current(next.key, next.file, next.prepared).finally(() => {
        active.current -= 1;
        pump();
      });
    }
  }, []);

  const handleFiles = (files: FileList | File[] | null) => {
    if (!files?.length) return;
    const room = Math.max(0, max - valueRef.current.length - pendingCount.current);
    const accepted = Array.from(files).slice(0, room);
    setLeftOut(files.length - accepted.length);

    const added = accepted.map((file) => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      status: "waiting" as const,
    }));
    if (!added.length) return;

    pendingCount.current += added.length;
    setPending((current) => [...current, ...added]);
    waiting.current.push(...added.map(({ key, file }) => ({ key, file })));
    pump();
  };

  const retry = (item: PendingUpload) => {
    setPending((current) =>
      current.map((p) => (p.key === item.key ? { ...p, status: "waiting", error: undefined } : p)),
    );
    waiting.current.push({ key: item.key, file: item.file, prepared: item.prepared });
    pump();
  };

  const discard = (item: PendingUpload) => {
    if (item.prepared?.thumbUrl) URL.revokeObjectURL(item.prepared.thumbUrl);
    waiting.current = waiting.current.filter((entry) => entry.key !== item.key);
    setPending((current) => current.filter((p) => p.key !== item.key));
  };

  // Counted in a ref as well as in state so that photos arriving in quick
  // succession — the shutter pressed five times in two seconds — each see the
  // ones before them when checking how much room is left.
  const pendingCount = useRef(0);
  pendingCount.current = pending.length;

  const inFlight = pending.filter((item) => item.status !== "failed").length;

  // Leaving the page mid-upload loses whatever has not gone up yet.
  useEffect(() => {
    if (!inFlight) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [inFlight]);

  const failed = pending.filter((item) => item.status === "failed");
  const shownPending = [
    ...failed,
    ...pending.filter((item) => item.status !== "failed").slice(0, PENDING_SHOWN),
  ];
  const hiddenPending = pending.length - shownPending.length;
  const shownSaved = showAll ? value : value.slice(0, THUMBNAILS_SHOWN);

  const removeSaved = (url: string) => onChange(value.filter((u) => u !== url));

  // The picker is emptied before it opens, so choosing the same photo twice
  // in a row still counts as a choice. Not after the photos are read, which
  // is where this used to be: on some phones the chosen files are temporary
  // copies that belong to the picker, and emptying it while they wait their
  // turn to upload can take them away. For the same reason it is left alone
  // while anything from the last pick is still on its way.
  const openPicker = (input: HTMLInputElement | null) => {
    if (!input) return;
    if (!pendingCount.current) input.value = "";
    input.click();
  };

  return (
    <div className="space-y-2">
      <input
        id={cameraInputId}
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(event) => handleFiles(event.target.files)}
      />
      <input
        id={libraryInputId}
        ref={libraryRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => handleFiles(event.target.files)}
      />

      {value.length || pending.length ? (
        <div className="flex flex-wrap gap-2">
          {shownSaved.map((url) => (
            <div key={url} className="group relative">
              <button
                type="button"
                onClick={() => setViewing(url)}
                className="block h-20 w-20 overflow-hidden rounded-lg border border-ink-200 bg-ink-100"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={url}
                  alt="Attached photo"
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
              </button>
              {!disabled ? (
                <button
                  type="button"
                  onClick={() => removeSaved(url)}
                  aria-label="Remove photo"
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-ink-900 text-xs text-white shadow"
                >
                  ✕
                </button>
              ) : null}
            </div>
          ))}

          {value.length > shownSaved.length ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="flex h-20 w-20 flex-col items-center justify-center rounded-lg border border-ink-200 bg-ink-50 text-xs font-medium text-ink-700"
            >
              <span className="text-base">+{value.length - shownSaved.length}</span>
              Show all
            </button>
          ) : null}

          {shownPending.map((item) => (
            <div key={item.key} className="relative">
              <div className="h-20 w-20 overflow-hidden rounded-lg border border-ink-200 bg-ink-200">
                {item.prepared?.thumbUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.prepared.thumbUrl}
                    alt=""
                    className={`h-full w-full object-cover ${
                      item.status === "failed" ? "opacity-40" : "opacity-60"
                    }`}
                  />
                ) : null}
              </div>
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5">
                {item.status !== "failed" ? (
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/60 border-t-white" />
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => retry(item)}
                      className="rounded bg-ink-900/80 px-1.5 py-0.5 text-[11px] font-medium text-white"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => discard(item)}
                      className="text-[11px] text-rust-700 underline"
                    >
                      Discard
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}

          {hiddenPending > 0 ? (
            <div className="flex h-20 w-20 flex-col items-center justify-center rounded-lg border border-dashed border-ink-300 bg-ink-50 text-xs text-ink-600">
              <span className="text-base font-medium">+{hiddenPending}</span>
              waiting
            </div>
          ) : null}
        </div>
      ) : null}

      {value.length > 1 || inFlight ? (
        <p className="text-xs text-ink-500" aria-live="polite">
          {value.length} photo{value.length === 1 ? "" : "s"} attached
          {inFlight
            ? ` · ${inFlight} still uploading — keep this page open until they finish`
            : ""}
          {showAll && value.length > THUMBNAILS_SHOWN ? (
            <>
              {" · "}
              <button type="button" className="underline" onClick={() => setShowAll(false)}>
                Show fewer
              </button>
            </>
          ) : null}
        </p>
      ) : null}

      {leftOut > 0 ? (
        <p className="text-xs text-ochre-800">
          {leftOut} photo{leftOut === 1 ? " was" : "s were"} left out: an item holds up to {max}.
        </p>
      ) : null}

      {queuedCount ? (
        <p className="text-xs text-ochre-800">
          No connection — {queuedCount} photo{queuedCount === 1 ? "" : "s"} saved on this device.
          {" "}They&apos;ll upload automatically, and it&apos;s safe to close the app.
        </p>
      ) : null}

      {failed.length ? (
        <p className="text-xs text-rust-700">
          {failed[0].error} — {failed.length === 1 ? "the photo is" : `${failed.length} photos are`}{" "}
          still here, so retry once you have signal.{" "}
          {failed.length > 1 ? (
            <button type="button" className="underline" onClick={() => failed.forEach(retry)}>
              Retry all
            </button>
          ) : null}
        </p>
      ) : null}

      {!disabled && remaining > 0 ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              if (inAppCameraAvailable()) setCameraOpen(true);
              else openPicker(cameraRef.current);
            }}
          >
            <IconCamera size={15} /> {label}
          </button>
          <button
            type="button"
            className="btn-ghost text-sm"
            onClick={() => openPicker(libraryRef.current)}
          >
            Choose from gallery
          </button>
        </div>
      ) : null}

      {hint ? <p className="text-xs text-ink-400">{hint}</p> : null}
      {remaining <= 0 && max > 1 ? (
        <p className="text-xs text-ink-400">
          That&apos;s the maximum of {max} photos. Remove one to add another.
        </p>
      ) : null}

      {viewing ? <Lightbox url={viewing} onClose={() => setViewing(null)} /> : null}

      {cameraOpen ? (
        <MultiShotCamera
          remaining={Math.max(0, remaining)}
          onShot={(file) => handleFiles([file])}
          onClose={() => setCameraOpen(false)}
          onUseDeviceCamera={() => {
            setCameraOpen(false);
            cameraRef.current?.click();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Whether to open the in-app camera rather than the phone's own.
 *
 * Only on touch devices. On a laptop the same call would turn on the webcam,
 * when what somebody at a desk wants from this button is to pick a file.
 */
function inAppCameraAvailable(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  if (!navigator.mediaDevices?.getUserMedia) return false;
  return window.matchMedia?.("(pointer: coarse)").matches ?? false;
}

/** The zoom buttons under the viewfinder. 0.5 is added when the phone has a wide lens. */
const ZOOM_STEPS = [1, 2, 3];
/** How far a pinch can go when the zoom is done by cropping the picture. */
const MAX_DIGITAL_ZOOM = 4;

type HardwareZoom = { min: number; max: number; step: number };
type ZoomableTrack = Omit<MediaStreamTrack, "getCapabilities"> & {
  getCapabilities?: () => { zoom?: HardwareZoom };
};

/**
 * A camera that stays open between shots.
 *
 * Each press of the shutter hands one picture to `onShot` and the viewfinder
 * carries on, so the upload of the first is under way while the second is
 * being framed. It closes on Done, or by itself when there is no room left.
 *
 * Zoom works on every phone: where the browser lets the page drive the lens it
 * does, and where it doesn't the middle of the picture is enlarged instead.
 * The wide ".5" view needs the phone's second lens, which only some browsers
 * hand over, so that button appears only when it is there.
 */
function MultiShotCamera({
  remaining,
  onShot,
  onClose,
  onUseDeviceCamera,
}: {
  /** How many more photos may be attached. */
  remaining: number;
  onShot: (file: File) => void;
  onClose: () => void;
  onUseDeviceCamera: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const mainDeviceId = useRef<string | null>(null);
  const [state, setState] = useState<"starting" | "ready" | "unavailable">("starting");
  const [shots, setShots] = useState<string[]>([]);
  const [flash, setFlash] = useState(false);
  const [taken, setTaken] = useState(0);

  /** What the person asked for: 1 is the normal view, 0.5 the wide lens. */
  const [zoom, setZoom] = useState(1);
  const [hardware, setHardware] = useState<HardwareZoom | null>(null);
  const [wideDeviceId, setWideDeviceId] = useState<string | null>(null);
  const [onWideLens, setOnWideLens] = useState(false);

  const stop = () => {
    // Turns the camera light off; a stream left running keeps it on.
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  /** Opens the back camera, or one particular lens when given its id. */
  const start = useCallback(async (deviceId?: string) => {
    const mine = ++generation.current;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setHardware(null);

    try {
      const wanted: MediaTrackConstraints = {
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: "environment" } }),
        // A little more than photos are stored at, so a zoomed shot that is
        // cropped from the middle still has detail in it.
        width: { ideal: 2560 },
        height: { ideal: 1440 },
      };
      // Asking for zoom is what makes some browsers hand over control of the
      // lens. One that objects to the request gets asked again without it, and
      // zoom falls back to cropping.
      const granted = await navigator.mediaDevices
        .getUserMedia({ audio: false, video: { ...wanted, zoom: true } as MediaTrackConstraints })
        .catch(() => navigator.mediaDevices.getUserMedia({ audio: false, video: wanted }));
      if (mine !== generation.current) {
        granted.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = granted;

      const track = granted.getVideoTracks()[0] as unknown as ZoomableTrack | undefined;
      const range = track?.getCapabilities?.().zoom;
      setHardware(range && range.max > range.min ? range : null);

      if (!deviceId) {
        mainDeviceId.current = track?.getSettings().deviceId ?? null;
        // Lens names are only readable once camera access has been given.
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const wide = devices.find(
          (device) =>
            device.kind === "videoinput" &&
            /ultra/i.test(device.label) &&
            !/front|frontal|user|selfie/i.test(device.label) &&
            device.deviceId !== mainDeviceId.current,
        );
        if (mine === generation.current) setWideDeviceId(wide?.deviceId ?? null);
      }

      const video = videoRef.current;
      if (!video) return;
      video.srcObject = granted;
      await video.play().catch(() => undefined);
      if (mine === generation.current) setState("ready");
    } catch {
      if (mine === generation.current) setState("unavailable");
    }
  }, []);

  useEffect(() => {
    void start();
    return () => {
      generation.current += 1;
      stop();
    };
  }, [start]);

  // Thumbnails are held as object URLs, which the browser keeps until told otherwise.
  const shotsRef = useRef<string[]>([]);
  shotsRef.current = shots;
  useEffect(() => () => shotsRef.current.forEach((url) => URL.revokeObjectURL(url)), []);

  // The page underneath should not scroll while this is up.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // A lens that reports less than 1 can go wide by itself, with no second camera.
  const lensGoesWide = Boolean(hardware && hardware.min < 1);
  const wideAvailable = lensGoesWide || Boolean(wideDeviceId);
  // Lens zoom is counted from the lens's own starting point, which is 1 on a
  // phone and can be some other number on other cameras.
  const lensBase = hardware ? (hardware.min < 1 ? 1 : hardware.min) : 1;
  const lensMax = hardware ? hardware.max / lensBase : 1;
  const maxZoom = Math.max(MAX_DIGITAL_ZOOM, Math.min(10, lensMax));

  // How much of the zoom the lens does, and how much is left to cropping.
  const lensZoom = onWideLens ? 1 : hardware ? Math.min(Math.max(zoom, hardware.min / lensBase), lensMax) : 1;
  const cropZoom = onWideLens ? 1 : Math.max(1, zoom / lensZoom);
  const cropRef = useRef(1);
  cropRef.current = cropZoom;

  useEffect(() => {
    if (!hardware || onWideLens) return;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const value = Math.min(hardware.max, Math.max(hardware.min, lensZoom * lensBase));
    track
      .applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] })
      .catch(() => undefined);
  }, [hardware, lensBase, lensZoom, onWideLens]);

  const chooseZoom = (level: number) => {
    if (level < 1) {
      if (lensGoesWide) {
        setZoom(Math.max(0.5, hardware!.min));
      } else if (wideDeviceId) {
        setZoom(0.5);
        if (!onWideLens) {
          setOnWideLens(true);
          setState("starting");
          void start(wideDeviceId);
        }
      }
      return;
    }
    setZoom(Math.min(level, maxZoom));
    if (onWideLens) {
      setOnWideLens(false);
      setState("starting");
      void start(mainDeviceId.current ?? undefined);
    }
  };

  // Two fingers on the picture zoom it, as in the phone's own camera.
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const spread = (touches: React.TouchList) =>
    Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY,
    );
  const onTouchStart = (event: React.TouchEvent) => {
    if (event.touches.length === 2) {
      pinch.current = { distance: spread(event.touches), zoom: Math.max(1, zoom) };
    }
  };
  const onTouchMove = (event: React.TouchEvent) => {
    if (event.touches.length !== 2 || !pinch.current) return;
    const next = pinch.current.zoom * (spread(event.touches) / pinch.current.distance);
    chooseZoom(Math.round(Math.min(maxZoom, Math.max(1, next)) * 10) / 10);
  };
  const onTouchEnd = (event: React.TouchEvent) => {
    if (event.touches.length < 2) pinch.current = null;
  };

  const full = remaining <= 0;

  const shoot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || full) return;

    // Whatever the lens could not zoom is taken from the middle of the frame,
    // which is what the viewfinder is showing.
    const crop = cropRef.current;
    const width = Math.round(video.videoWidth / crop);
    const height = Math.round(video.videoHeight / crop);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(
      video,
      (video.videoWidth - width) / 2,
      (video.videoHeight - height) / 2,
      width,
      height,
      0,
      0,
      width,
      height,
    );

    setFlash(true);
    window.setTimeout(() => setFlash(false), 120);
    const last = remaining === 1;

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        // Only the latest few are kept as thumbnails: a hundred of them would
        // hold a hundred full pictures in memory for no reason.
        setShots((current) => {
          const next = [...current, URL.createObjectURL(blob)];
          next.slice(0, -8).forEach((url) => URL.revokeObjectURL(url));
          return next.slice(-8);
        });
        setTaken((count) => count + 1);
        onShot(new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
        if (last) onClose();
      },
      "image/jpeg",
      0.9,
    );
  };
  const steps = [...(wideAvailable ? [0.5] : []), ...ZOOM_STEPS];
  const activeStep = steps.reduce((best, step) =>
    Math.abs(step - zoom) < Math.abs(best - zoom) ? step : best,
  );
  const zoomLabel = (level: number) =>
    level < 1 ? ".5" : `${Number.isInteger(level) ? level : level.toFixed(1)}×`;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-black text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Camera"
    >
      <div
        className="relative min-h-0 flex-1 touch-none overflow-hidden"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        {/* muted and playsInline are what let an iPhone show the picture in the page at all. */}
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="absolute inset-0 h-full w-full object-contain transition-transform duration-100"
          style={{ transform: `scale(${cropZoom})` }}
        />
        {flash ? <div className="absolute inset-0 bg-white/70" /> : null}

        {state === "starting" ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">
            Opening the camera…
          </p>
        ) : null}

        {state === "unavailable" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-sm text-white/90">
              The camera can&apos;t be opened here. If the phone asked for permission and you chose
              no, allow the camera for this site in the browser&apos;s settings.
            </p>
            <button
              type="button"
              className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-ink-900"
              onClick={onUseDeviceCamera}
            >
              Use the phone&apos;s camera instead
            </button>
            <p className="text-xs text-white/60">That way takes one photo at a time.</p>
          </div>
        ) : null}

        {state !== "unavailable" ? (
          <div
            className="absolute inset-x-0 bottom-3 flex justify-center"
            role="group"
            aria-label="Zoom"
          >
            <div className="flex items-center gap-1 rounded-full bg-black/55 p-1 backdrop-blur">
              {steps.map((step) => {
                const current = step === activeStep;
                return (
                  <button
                    key={step}
                    type="button"
                    aria-pressed={current}
                    aria-label={step < 1 ? "Wide angle" : `Zoom ${step} times`}
                    onClick={() => chooseZoom(step)}
                    className={`flex h-9 min-w-9 items-center justify-center rounded-full px-2 text-xs font-semibold tabular-nums ${
                      current ? "bg-white text-ink-900" : "text-white"
                    }`}
                  >
                    {current ? zoomLabel(zoom) : zoomLabel(step)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      <div
        className="shrink-0 space-y-3 bg-black/90 px-4 pt-3"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <div className="flex h-12 items-center gap-2 overflow-x-auto">
          {shots.length ? (
            shots.map((url) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={url}
                src={url}
                alt=""
                className="h-12 w-12 shrink-0 rounded-md border border-white/30 object-cover"
              />
            ))
          ) : (
            <p className="text-xs text-white/60">
              Take as many as you need, then press Done. Pinch the picture to zoom.
            </p>
          )}
        </div>

        <div className="grid grid-cols-3 items-center">
          <p className="text-sm text-white/80" aria-live="polite">
            {taken ? `${taken} taken` : ""}
            {full ? " · that's the limit" : ""}
          </p>
          <button
            type="button"
            onClick={shoot}
            disabled={state !== "ready" || full}
            aria-label="Take photo"
            className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border-4 border-white disabled:opacity-30"
          >
            <span className="h-12 w-12 rounded-full bg-white" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="justify-self-end rounded-lg bg-white px-4 py-2 text-sm font-semibold text-ink-900"
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Full-screen photo view. */
export function Lightbox({ url, onClose }: { url: string; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink-900/90 p-4"
      onClick={onClose}
      role="presentation"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Photo" className="max-h-full max-w-full rounded-lg object-contain" />
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute right-4 top-4 rounded-full bg-white/90 px-3 py-1.5 text-sm font-medium text-ink-900"
      >
        Close
      </button>
    </div>
  );
}

/** Read-only strip of photo thumbnails with a tap-to-enlarge viewer. */
export function PhotoStrip({ urls, size = 64 }: { urls: string[]; size?: number }) {
  const [viewing, setViewing] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  if (!urls.length) return null;
  const shown = showAll ? urls : urls.slice(0, THUMBNAILS_SHOWN);

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {shown.map((url) => (
          <button
            key={url}
            type="button"
            onClick={() => setViewing(url)}
            className="overflow-hidden rounded-lg border border-ink-200 bg-ink-100"
            style={{ width: size, height: size }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt="Photo" loading="lazy" className="h-full w-full object-cover" />
          </button>
        ))}
        {urls.length > shown.length ? (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="flex flex-col items-center justify-center rounded-lg border border-ink-200 bg-ink-50 text-[11px] font-medium text-ink-700"
            style={{ width: size, height: size }}
          >
            <span className="text-sm">+{urls.length - shown.length}</span>
            Show all
          </button>
        ) : null}
      </div>
      {viewing ? <Lightbox url={viewing} onClose={() => setViewing(null)} /> : null}
    </>
  );
}

/**
 * One picture is opened at a time, across every photo control on the page.
 * Opening is the expensive part: the shrunk copy is a few hundred KB, the
 * opened original can be 100MB.
 */
let decodeTurn: Promise<unknown> = Promise.resolve();

function downscale(file: File): Promise<Prepared> {
  const mine = decodeTurn.then(() => shrink(file));
  decodeTurn = mine.catch(() => undefined);
  return mine;
}

/**
 * Opens the picture, by whichever route this browser offers.
 *
 * `imageOrientation: "from-image"` is what stops photos arriving sideways:
 * phones record rotation in EXIF rather than rotating the pixels, and drawing
 * to a canvas discards that metadata. An image tag applies it on its own.
 */
async function openImage(file: File): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
} | null> {
  if (typeof createImageBitmap === "function") {
    // With the option spelled out, then without it for a browser that
    // rejects the option itself (turning the picture upright is the default
    // behaviour in current ones).
    for (const options of [{ imageOrientation: "from-image" } as ImageBitmapOptions, undefined]) {
      try {
        const bitmap = await createImageBitmap(file, options);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: () => bitmap.close(),
        };
      } catch {
        // Some browsers refuse a format here that an ordinary image tag
        // opens without complaint; that is tried last.
      }
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    if (!image.naturalWidth) throw new Error("empty image");
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => {
        image.src = "";
        URL.revokeObjectURL(url);
      },
    };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

async function shrink(file: File): Promise<Prepared> {
  const asIs: Prepared = { file, width: null, height: null, thumbUrl: null };
  try {
    const opened = await openImage(file);
    if (!opened) return asIs;

    const scale = Math.min(1, MAX_EDGE / Math.max(opened.width, opened.height));
    const width = Math.round(opened.width * scale);
    const height = Math.round(opened.height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      opened.close();
      return asIs;
    }
    context.drawImage(opened.source, 0, 0, width, height);
    opened.close();

    const blob = await toJpeg(canvas, JPEG_QUALITY);

    // The tile's small copy, drawn from the shrunk picture.
    let thumbUrl: string | null = null;
    const thumbScale = Math.min(1, THUMB_EDGE / Math.max(width, height));
    const thumb = document.createElement("canvas");
    thumb.width = Math.max(1, Math.round(width * thumbScale));
    thumb.height = Math.max(1, Math.round(height * thumbScale));
    const thumbContext = thumb.getContext("2d");
    if (thumbContext) {
      thumbContext.drawImage(canvas, 0, 0, thumb.width, thumb.height);
      const thumbBlob = await toJpeg(thumb, 0.7);
      if (thumbBlob) thumbUrl = URL.createObjectURL(thumbBlob);
    }
    // Hand the memory back now rather than whenever the browser gets to it.
    canvas.width = canvas.height = 0;
    thumb.width = thumb.height = 0;

    if (!blob) return { ...asIs, thumbUrl };

    // Re-encoding a small screenshot can make it bigger — keep the smaller one.
    if (blob.size >= file.size && scale === 1) return { file, width, height, thumbUrl };

    const name = file.name.replace(/\.[^.]+$/, "") || "photo";
    return {
      file: new File([blob], `${name}.jpg`, { type: "image/jpeg" }),
      width,
      height,
      thumbUrl,
    };
  } catch {
    return asIs;
  }
}
