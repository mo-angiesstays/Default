"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/client";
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
 */

export type UploadedPhoto = { id: string; url: string };

const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.82;

type PendingUpload = {
  key: string;
  file: File;
  previewUrl: string;
  status: "uploading" | "failed";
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

  const remaining = max - value.length - pending.length;

  const upload = useCallback(
    async (key: string, file: File) => {
      try {
        const prepared = await downscale(file);
        const form = new FormData();
        form.append("file", prepared.file);
        if (prepared.width) form.append("width", String(prepared.width));
        if (prepared.height) form.append("height", String(prepared.height));

        const result = await api<UploadedPhoto>("/api/media", {
          method: "POST",
          body: form,
        });

        setPending((current) => {
          const match = current.find((item) => item.key === key);
          if (match) URL.revokeObjectURL(match.previewUrl);
          return current.filter((item) => item.key !== key);
        });
        // Read the latest value at call time, and record this one straight
        // away: several uploads can land together, before the parent has
        // re-rendered with the first, and each must build on the one before.
        const next = [...valueRef.current, result.url];
        valueRef.current = next;
        onChange(next);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Upload failed";

        // Park it on the device so closing the tab doesn't lose the photo.
        // Only possible when we know where it should end up.
        let parked = false;
        if (queueTarget && offlineSupported()) {
          try {
            const prepared = await downscale(file);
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

  const handleFiles = (files: FileList | File[] | null) => {
    if (!files?.length) return;
    const accepted = Array.from(files).slice(0, Math.max(0, remaining));

    for (const file of accepted) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const previewUrl = URL.createObjectURL(file);
      setPending((current) => [...current, { key, file, previewUrl, status: "uploading" }]);
      void upload(key, file);
    }
  };

  const retry = (item: PendingUpload) => {
    setPending((current) =>
      current.map((p) => (p.key === item.key ? { ...p, status: "uploading", error: undefined } : p)),
    );
    void upload(item.key, item.file);
  };

  const discard = (item: PendingUpload) => {
    URL.revokeObjectURL(item.previewUrl);
    setPending((current) => current.filter((p) => p.key !== item.key));
  };

  const removeSaved = (url: string) => onChange(value.filter((u) => u !== url));

  return (
    <div className="space-y-2">
      <input
        id={cameraInputId}
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(event) => {
          handleFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        id={libraryInputId}
        ref={libraryRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          handleFiles(event.target.files);
          event.target.value = "";
        }}
      />

      {value.length || pending.length ? (
        <div className="flex flex-wrap gap-2">
          {value.map((url) => (
            <div key={url} className="group relative">
              <button
                type="button"
                onClick={() => setViewing(url)}
                className="block h-20 w-20 overflow-hidden rounded-lg border border-ink-200 bg-ink-100"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="Attached photo" className="h-full w-full object-cover" />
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

          {pending.map((item) => (
            <div key={item.key} className="relative">
              <div className="h-20 w-20 overflow-hidden rounded-lg border border-ink-200 bg-ink-100">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.previewUrl}
                  alt=""
                  className={`h-full w-full object-cover ${
                    item.status === "failed" ? "opacity-40" : "opacity-60"
                  }`}
                />
              </div>
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5">
                {item.status === "uploading" ? (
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
        </div>
      ) : null}

      {queuedCount ? (
        <p className="text-xs text-ochre-800">
          No connection — {queuedCount} photo{queuedCount === 1 ? "" : "s"} saved on this device.
          {" "}They&apos;ll upload automatically, and it&apos;s safe to close the app.
        </p>
      ) : null}

      {pending.some((item) => item.status === "failed") ? (
        <p className="text-xs text-rust-700">
          {pending.find((item) => item.status === "failed")?.error} — the photo is still here, so
          retry once you have signal.
        </p>
      ) : null}

      {!disabled && remaining > 0 ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              if (inAppCameraAvailable()) setCameraOpen(true);
              else cameraRef.current?.click();
            }}
          >
            <IconCamera size={15} /> {label}
          </button>
          <button
            type="button"
            className="btn-ghost text-sm"
            onClick={() => libraryRef.current?.click()}
          >
            Choose existing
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

/**
 * A camera that stays open between shots.
 *
 * Each press of the shutter hands one picture to `onShot` and the viewfinder
 * carries on, so the upload of the first is under way while the second is
 * being framed. It closes on Done, or by itself when there is no room left.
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
  const [state, setState] = useState<"starting" | "ready" | "unavailable">("starting");
  const [shots, setShots] = useState<string[]>([]);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: {
          // The back camera, at about the size photos are stored at anyway.
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      })
      .then(async (granted) => {
        if (cancelled) {
          granted.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = granted;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = granted;
        await video.play().catch(() => undefined);
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("unavailable");
      });

    return () => {
      cancelled = true;
      // Turns the camera light off; a stream left running keeps it on.
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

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

  const full = remaining <= 0;

  const shoot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || full) return;

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(video, 0, 0);

    setFlash(true);
    window.setTimeout(() => setFlash(false), 120);
    const last = remaining === 1;

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        setShots((current) => [...current, URL.createObjectURL(blob)]);
        onShot(new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
        if (last) onClose();
      },
      "image/jpeg",
      0.9,
    );
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-black text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Camera"
    >
      <div className="relative min-h-0 flex-1">
        {/* muted and playsInline are what let an iPhone show the picture in the page at all. */}
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="absolute inset-0 h-full w-full object-contain"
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
              Take as many as you need, then press Done.
            </p>
          )}
        </div>

        <div className="grid grid-cols-3 items-center">
          <p className="text-sm text-white/80" aria-live="polite">
            {shots.length ? `${shots.length} taken` : ""}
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
  if (!urls.length) return null;

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {urls.map((url) => (
          <button
            key={url}
            type="button"
            onClick={() => setViewing(url)}
            className="overflow-hidden rounded-lg border border-ink-200 bg-ink-100"
            style={{ width: size, height: size }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt="Photo" className="h-full w-full object-cover" />
          </button>
        ))}
      </div>
      {viewing ? <Lightbox url={viewing} onClose={() => setViewing(null)} /> : null}
    </>
  );
}

/**
 * Shrinks a camera photo to something that uploads over a weak connection.
 *
 * `imageOrientation: "from-image"` is what stops photos arriving sideways:
 * phones record rotation in EXIF rather than rotating the pixels, and drawing
 * to a canvas discards that metadata. If anything here fails — an exotic
 * format, a browser without createImageBitmap — the original file is sent
 * unchanged rather than losing the photo.
 */
async function downscale(
  file: File,
): Promise<{ file: File; width: number | null; height: number | null }> {
  try {
    if (typeof createImageBitmap !== "function") return { file, width: null, height: null };

    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      bitmap.close();
      return { file, width: null, height: null };
    }
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );
    if (!blob) return { file, width: null, height: null };

    // Re-encoding a small screenshot can make it bigger — keep the smaller one.
    if (blob.size >= file.size && scale === 1) return { file, width, height };

    const name = file.name.replace(/\.[^.]+$/, "") || "photo";
    return {
      file: new File([blob], `${name}.jpg`, { type: "image/jpeg" }),
      width,
      height,
    };
  } catch {
    return { file, width: null, height: null };
  }
}
