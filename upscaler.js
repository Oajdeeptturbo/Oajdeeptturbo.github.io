(() => {
  const ORT_CDN = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist";
  const MODEL_URL = "./models/realesr-general-x4v3.onnx";
  const SHARPEN_STRENGTH = { low: 0.25, medium: 0.55, high: 0.9 };

  let ortLoadPromise = null;
  const ortSessions = {};

  const withTimeout = (promise, ms, message) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });

  const loadOrt = () => {
    if (window.ort) return Promise.resolve(window.ort);
    if (ortLoadPromise) return ortLoadPromise;
    ortLoadPromise = withTimeout(
      new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = `${ORT_CDN}/ort.webgpu.min.js`;
        script.async = true;
        script.onload = () => {
          if (window.ort) {
            window.ort.env.wasm.wasmPaths = `${ORT_CDN}/`;
            window.ort.env.wasm.numThreads = 1;
            window.ort.env.wasm.proxy = false;
            resolve(window.ort);
          } else {
            reject(new Error("onnxruntime-web failed to initialize."));
          }
        };
        script.onerror = () => reject(new Error("Could not load onnxruntime-web from CDN."));
        document.head.appendChild(script);
      }),
      15000,
      "Timed out loading ONNX Runtime from CDN."
    ).catch((err) => {
      ortLoadPromise = null;
      throw err;
    });
    return ortLoadPromise;
  };

  const getAiSession = async (computeMode, onPhase) => {
    if (onPhase) onPhase("Loading ONNX WebGPU AI runtime...", 14);
    const ort = await loadOrt();
    const hasWebGpu = Boolean(navigator.gpu);
    if (computeMode === "gpu" && !hasWebGpu) {
      throw new Error("WebGPU is not available; using WebGL2 GPU shader.");
    }
    const providerKey = computeMode === "cpu" ? "wasm" : hasWebGpu ? "webgpu" : "wasm";
    if (ortSessions[providerKey]) {
      return { ort, ...ortSessions[providerKey] };
    }

    if (onPhase) onPhase("Loading Real-ESRGAN x4v3 model & WASM...", 22);
    const providers = providerKey === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
    const session = await withTimeout(
      ort.InferenceSession.create(MODEL_URL, {
        executionProviders: providers,
        graphOptimizationLevel: "all",
      }),
      25000,
      "Timed out initializing Real-ESRGAN ONNX session."
    );
    const label =
      providerKey === "webgpu"
        ? "Real-ESRGAN x4v3 AI (Browser GPU · WebGPU)"
        : "Real-ESRGAN x4v3 AI (Browser CPU · WASM)";
    ortSessions[providerKey] = { session, label };
    return { ort, session, label };
  };

  const VERT_SRC = `#version 300 es
    in vec2 aPos;
    out vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const FRAG_SRC = `#version 300 es
    precision highp float;
    uniform sampler2D uTex;
    uniform vec2 uSrcSize;
    uniform float uSharpness;
    in vec2 vUv;
    out vec4 outColor;

    vec4 cubicWeights(float v) {
      vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
      vec4 s = n * n * n;
      float x = s.x;
      float y = s.y - 4.0 * s.x;
      float z = s.z - 4.0 * s.y + 6.0 * s.x;
      float w = 6.0 - x - y - z;
      return vec4(x, y, z, w) * (1.0 / 6.0);
    }

    vec4 sampleBicubic(sampler2D tex, vec2 uv, vec2 texSize) {
      vec2 texCoords = uv * texSize - 0.5;
      vec2 fxy = fract(texCoords);
      texCoords -= fxy;

      vec4 xcubic = cubicWeights(fxy.x);
      vec4 ycubic = cubicWeights(fxy.y);

      vec4 c = texCoords.xxyy + vec2(-0.5, 1.5).xyxy;
      vec4 s = vec4(xcubic.xz + xcubic.yw, ycubic.xz + ycubic.yw);
      vec4 offset = c + vec4(xcubic.yw, ycubic.yw) / s;
      offset /= texSize.xxyy;

      vec4 sample0 = texture(tex, offset.xz);
      vec4 sample1 = texture(tex, offset.yz);
      vec4 sample2 = texture(tex, offset.xw);
      vec4 sample3 = texture(tex, offset.yw);

      float sx = s.x / (s.x + s.y);
      float sy = s.z / (s.z + s.w);
      return mix(mix(sample3, sample2, sx), mix(sample1, sample0, sx), sy);
    }

    void main() {
      vec2 invDst = 1.0 / (uSrcSize * 2.0);
      vec4 c = sampleBicubic(uTex, vUv, uSrcSize);
      vec3 n = sampleBicubic(uTex, vUv + vec2(0.0, -invDst.y), uSrcSize).rgb;
      vec3 s = sampleBicubic(uTex, vUv + vec2(0.0, invDst.y), uSrcSize).rgb;
      vec3 e = sampleBicubic(uTex, vUv + vec2(invDst.x, 0.0), uSrcSize).rgb;
      vec3 w = sampleBicubic(uTex, vUv + vec2(-invDst.x, 0.0), uSrcSize).rgb;

      vec3 blur = (n + s + e + w) * 0.25;
      vec3 detail = c.rgb - blur;
      vec3 sharpened = clamp(c.rgb + detail * uSharpness, 0.0, 1.0);
      outColor = vec4(sharpened, c.a);
    }
  `;

  const fitTargetDimensions = (srcW, srcH, maxW, maxH) => {
    const ratio = Math.min(maxW / srcW, maxH / srcH);
    const w = Math.max(2, Math.round((srcW * ratio) / 2) * 2);
    const h = Math.max(2, Math.round((srcH * ratio) / 2) * 2);
    return { width: w, height: h };
  };

  const detectHardware = () => {
    const cores = navigator.hardwareConcurrency || 4;
    const webgpu = Boolean(navigator.gpu);
    let webgl2 = false;
    let gpuName = "Browser GPU";
    try {
      const testCanvas = document.createElement("canvas");
      const gl = testCanvas.getContext("webgl2");
      if (gl) {
        webgl2 = true;
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        if (dbg) {
          gpuName = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || gpuName;
        }
      }
    } catch {
      webgl2 = false;
    }
    return { webgpu, webgl2, gpuName, cores };
  };

  const createWebGLRenderer = (dstW, dstH) => {
    const canvas = document.createElement("canvas");
    canvas.width = dstW;
    canvas.height = dstH;
    const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true });
    if (!gl) return null;

    const compile = (type, src) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const aPos = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.useProgram(prog);
    const uTex = gl.getUniformLocation(prog, "uTex");
    const uSrcSize = gl.getUniformLocation(prog, "uSrcSize");
    const uSharpness = gl.getUniformLocation(prog, "uSharpness");
    gl.uniform1i(uTex, 0);

    return {
      canvas,
      draw(source, srcW, srcH, sharpness, flipY) {
        gl.viewport(0, 0, dstW, dstH);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY ? 1 : 0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.uniform2f(uSrcSize, srcW, srcH);
        gl.uniform1f(uSharpness, sharpness);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      },
      destroy() {
        gl.deleteTexture(tex);
        gl.deleteBuffer(buf);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      },
    };
  };

  const cpuUnsharp = (ctx, w, h, amount) => {
    const img = ctx.getImageData(0, 0, w, h);
    const src = img.data;
    const out = new Uint8ClampedArray(src.length);
    const stride = w * 4;

    for (let y = 0; y < h; y += 1) {
      const yUp = Math.max(0, y - 1) * stride;
      const yMid = y * stride;
      const yDn = Math.min(h - 1, y + 1) * stride;
      for (let x = 0; x < w; x += 1) {
        const xL = Math.max(0, x - 1) * 4;
        const xM = x * 4;
        const xR = Math.min(w - 1, x + 1) * 4;
        const i = yMid + xM;
        for (let c = 0; c < 3; c += 1) {
          const blur =
            (src[yUp + xM + c] + src[yDn + xM + c] + src[yMid + xL + c] + src[yMid + xR + c]) * 0.25;
          const val = src[i + c] + (src[i + c] - blur) * amount;
          out[i + c] = val < 0 ? 0 : val > 255 ? 255 : val;
        }
        out[i + 3] = src[i + 3];
      }
    }
    img.data.set(out);
    ctx.putImageData(img, 0, 0);
  };

  const runOnnxFrame = async (source, srcOrigW, srcOrigH, { ort, session, maxWidth, maxHeight, onTileProgress, signal }) => {
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];

    const maxInW = Math.max(64, Math.floor(maxWidth / 4));
    const maxInH = Math.max(64, Math.floor(maxHeight / 4));
    let srcW = srcOrigW;
    let srcH = srcOrigH;
    if (srcW > maxInW || srcH > maxInH) {
      const ratio = Math.min(maxInW / srcW, maxInH / srcH);
      srcW = Math.max(2, Math.round(srcW * ratio));
      srcH = Math.max(2, Math.round(srcH * ratio));
    }

    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true });
    srcCtx.drawImage(source, 0, 0, srcW, srcH);

    const outW = srcW * 4;
    const outH = srcH * 4;
    const outCanvas = document.createElement("canvas");
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext("2d");

    const tile = 160;
    const pad = 8;
    const tilesX = Math.ceil(srcW / tile);
    const tilesY = Math.ceil(srcH / tile);
    const totalTiles = Math.max(1, tilesX * tilesY);
    let done = 0;

    for (let ty = 0; ty < tilesY; ty += 1) {
      for (let tx = 0; tx < tilesX; tx += 1) {
        if (signal?.aborted) throw new Error("Local upscaling cancelled.");
        const x0 = tx * tile;
        const y0 = ty * tile;
        const x1 = Math.min(x0 + tile, srcW);
        const y1 = Math.min(y0 + tile, srcH);

        const px0 = Math.max(0, x0 - pad);
        const py0 = Math.max(0, y0 - pad);
        const px1 = Math.min(srcW, x1 + pad);
        const py1 = Math.min(srcH, y1 + pad);
        const pw = px1 - px0;
        const ph = py1 - py0;

        const imgData = srcCtx.getImageData(px0, py0, pw, ph).data;
        const chw = new Float32Array(3 * pw * ph);
        const plane = pw * ph;
        for (let i = 0; i < plane; i += 1) {
          chw[i] = imgData[i * 4] / 255.0;
          chw[plane + i] = imgData[i * 4 + 1] / 255.0;
          chw[plane * 2 + i] = imgData[i * 4 + 2] / 255.0;
        }

        const tensor = new ort.Tensor("float32", chw, [1, 3, ph, pw]);
        const outputs = await session.run({ [inputName]: tensor });
        const pred = outputs[outputName].data;
        const outPw = pw * 4;
        const outPh = ph * 4;
        const outPlane = outPw * outPh;

        const tileImg = new ImageData(outPw, outPh);
        const dst = tileImg.data;
        for (let i = 0; i < outPlane; i += 1) {
          const r = pred[i] * 255.0;
          const g = pred[outPlane + i] * 255.0;
          const b = pred[outPlane * 2 + i] * 255.0;
          dst[i * 4] = r < 0 ? 0 : r > 255 ? 255 : r;
          dst[i * 4 + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          dst[i * 4 + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
          dst[i * 4 + 3] = 255;
        }

        const tmp = document.createElement("canvas");
        tmp.width = outPw;
        tmp.height = outPh;
        tmp.getContext("2d").putImageData(tileImg, 0, 0);

        const cropX = (x0 - px0) * 4;
        const cropY = (y0 - py0) * 4;
        const cropW = (x1 - x0) * 4;
        const cropH = (y1 - y0) * 4;
        outCtx.drawImage(tmp, cropX, cropY, cropW, cropH, x0 * 4, y0 * 4, cropW, cropH);

        done += 1;
        if (onTileProgress) onTileProgress(done / totalTiles);
      }
    }

    if (outW < maxWidth && outH < maxHeight) {
      const fitted = fitTargetDimensions(outW, outH, maxWidth, maxHeight);
      const resized = document.createElement("canvas");
      resized.width = fitted.width;
      resized.height = fitted.height;
      const rctx = resized.getContext("2d");
      rctx.imageSmoothingEnabled = true;
      rctx.imageSmoothingQuality = "high";
      rctx.drawImage(outCanvas, 0, 0, fitted.width, fitted.height);
      return resized;
    }
    return outCanvas;
  };

  const upscaleImage = async (
    file,
    { maxWidth = 3840, maxHeight = 2160, sharpen = "medium", computeMode = "auto", onProgress, onPhase }
  ) => {
    const started = performance.now();
    const bitmap = await createImageBitmap(file);
    const sharpness = SHARPEN_STRENGTH[sharpen] ?? 0.55;

    let outputCanvas = null;
    let backendUsed = "";

    const tryOnnx = computeMode === "auto" || computeMode === "ai" || computeMode === "gpu";
    if (tryOnnx && computeMode !== "webgl2" && computeMode !== "cpu") {
      try {
        const { ort, session, label } = await getAiSession(computeMode, onPhase);
        if (onPhase) onPhase("Running Real-ESRGAN x4v3 AI tiles...", 30);
        outputCanvas = await runOnnxFrame(bitmap, bitmap.width, bitmap.height, {
          ort,
          session,
          maxWidth,
          maxHeight,
          onTileProgress: (frac) => onProgress && onProgress(Math.round(30 + frac * 65)),
        });
        backendUsed = label;
      } catch {
        // Fall through cleanly to instant zero-CDN GPU shader / CPU
      }
    }

    if (!outputCanvas) {
      const { width: dstW, height: dstH } = fitTargetDimensions(bitmap.width, bitmap.height, maxWidth, maxHeight);
      if (computeMode !== "cpu") {
        if (onPhase) onPhase("Upscaling with Browser GPU (WebGL2 shader)...", 60);
        const gpu = createWebGLRenderer(dstW, dstH);
        if (gpu) {
          gpu.draw(bitmap, bitmap.width, bitmap.height, sharpness * 1.4, true);
          outputCanvas = gpu.canvas;
          backendUsed = "Browser GPU Shader (WebGL2 Bicubic + Edge)";
        }
      }
      if (!outputCanvas) {
        if (onPhase) onPhase("Upscaling with Browser CPU...", 60);
        const canvas = document.createElement("canvas");
        canvas.width = dstW;
        canvas.height = dstH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, dstW, dstH);
        cpuUnsharp(ctx, dstW, dstH, sharpness);
        outputCanvas = canvas;
        backendUsed = "Browser CPU (Canvas2D + Unsharp)";
      }
    }

    const finalW = outputCanvas.width;
    const finalH = outputCanvas.height;
    bitmap.close();
    if (onProgress) onProgress(100);

    const blob = await new Promise((resolve, reject) => {
      outputCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Failed to encode upscaled PNG."))),
        "image/png"
      );
    });

    return {
      blob,
      width: finalW,
      height: finalH,
      backendUsed,
      elapsedMs: Math.round(performance.now() - started),
      ext: "png",
    };
  };

  const upscaleVideoOnnx = async (
    video,
    { ort, session, label, maxWidth, maxHeight, onProgress, onPhase, signal }
  ) => {
    const started = performance.now();
    const fitted = fitTargetDimensions(video.videoWidth || 1280, video.videoHeight || 720, maxWidth, maxHeight);
    const outCanvas = document.createElement("canvas");
    outCanvas.width = fitted.width;
    outCanvas.height = fitted.height;
    const outCtx = outCanvas.getContext("2d");

    const fps = 12;
    const duration = Math.max(0.2, video.duration || 1);
    const totalFrames = Math.max(1, Math.min(180, Math.floor(duration * fps)));

    const stream = outCanvas.captureStream(fps);
    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/webm";
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: fitted.width >= 3840 ? 16_000_000 : 10_000_000,
    });
    const chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const donePromise = new Promise((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      recorder.onerror = (ev) => reject(ev.error || new Error("Video encoding failed."));
    });

    const seekVideo = (targetTime) => {
      if (Math.abs(video.currentTime - targetTime) < 0.002 && video.readyState >= 2) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        video.onseeked = () => {
          clearTimeout(timer);
          resolve();
        };
        video.currentTime = targetTime;
      });
    };

    if (onPhase) onPhase("Running Real-ESRGAN AI on video frames...", 25);
    recorder.start(250);
    for (let i = 0; i < totalFrames; i += 1) {
      if (signal?.aborted) {
        if (recorder.state !== "inactive") recorder.stop();
        throw new Error("Local upscaling cancelled.");
      }
      const targetTime = Math.min(duration, i / fps);
      await seekVideo(targetTime);
      const aiCanvas = await runOnnxFrame(video, video.videoWidth, video.videoHeight, {
        ort,
        session,
        maxWidth,
        maxHeight,
        signal,
      });
      outCtx.drawImage(aiCanvas, 0, 0, fitted.width, fitted.height);
      const videoTrack = stream.getVideoTracks?.()[0];
      if (videoTrack && typeof videoTrack.requestFrame === "function") {
        videoTrack.requestFrame();
      }
      if (onProgress) {
        onProgress(Math.min(99, Math.round(25 + ((i + 1) / totalFrames) * 74)));
      }
    }
    if (recorder.state !== "inactive") recorder.stop();
    const blob = await donePromise;
    if (onProgress) onProgress(100);
    return {
      blob,
      width: fitted.width,
      height: fitted.height,
      backendUsed: `${label} (Frame-by-Frame)`,
      elapsedMs: Math.round(performance.now() - started),
      ext: "webm",
    };
  };

  const upscaleVideo = async (
    file,
    { maxWidth = 3840, maxHeight = 2160, sharpen = "medium", computeMode = "auto", onProgress, onPhase, signal }
  ) => {
    if (typeof MediaRecorder === "undefined") {
      throw new Error("MediaRecorder is not supported in this browser for local video upscaling.");
    }
    const started = performance.now();
    const videoUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.src = videoUrl;
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";

    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error("Could not decode the selected video in this browser."));
    });

    try {
      if (computeMode !== "cpu" && computeMode !== "webgl2" && navigator.gpu && video.duration > 0 && video.duration <= 10) {
        try {
          const { ort, session, label } = await getAiSession("auto", onPhase);
          return await upscaleVideoOnnx(video, {
            ort,
            session,
            label,
            maxWidth,
            maxHeight,
            onProgress,
            onPhase,
            signal,
          });
        } catch (err) {
          if (signal?.aborted) throw err;
        }
      }

      const { width: dstW, height: dstH } = fitTargetDimensions(
        video.videoWidth || 1280,
        video.videoHeight || 720,
        maxWidth,
        maxHeight
      );
      const sharpness = SHARPEN_STRENGTH[sharpen] ?? 0.55;

      let gpu = null;
      let cpuCanvas = null;
      let cpuCtx = null;
      let backendUsed = "Browser CPU (Canvas2D)";

      if (computeMode !== "cpu") {
        gpu = createWebGLRenderer(dstW, dstH);
        if (gpu) {
          backendUsed = "Browser GPU Shader (WebGL2 Bicubic + Edge)";
        } else if (computeMode === "gpu") {
          throw new Error("WebGL2 GPU is unavailable in this browser.");
        }
      }

      if (!gpu) {
        cpuCanvas = document.createElement("canvas");
        cpuCanvas.width = dstW;
        cpuCanvas.height = dstH;
        cpuCtx = cpuCanvas.getContext("2d");
        cpuCtx.imageSmoothingEnabled = true;
        cpuCtx.imageSmoothingQuality = "high";
      }

      if (onPhase) onPhase(`Upscaling video via ${backendUsed}...`, 15);
      const targetCanvas = gpu ? gpu.canvas : cpuCanvas;
      const stream = targetCanvas.captureStream(30);
      const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: dstW >= 3840 ? 16_000_000 : 10_000_000,
      });
      const chunks = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
        recorder.onerror = (ev) => reject(ev.error || new Error("Video encoding failed."));
      });

      let rafId = null;
      if (signal) {
        signal.addEventListener("abort", () => {
          try {
            video.pause();
            if (recorder.state !== "inactive") recorder.stop();
          } catch {
            // Ignore abort cleanup errors
          }
        });
      }

      recorder.start(250);
      await video.play();

      const renderLoop = () => {
        if (signal?.aborted) return;
        if (video.ended || video.paused) {
          if (recorder.state !== "inactive") recorder.stop();
          return;
        }
        if (gpu) {
          gpu.draw(video, video.videoWidth, video.videoHeight, sharpness * 1.4, true);
        } else if (cpuCtx) {
          cpuCtx.drawImage(video, 0, 0, dstW, dstH);
        }
        if (onProgress && video.duration > 0) {
          onProgress(Math.min(99, Math.round((video.currentTime / video.duration) * 100)));
        }
        rafId = requestAnimationFrame(renderLoop);
      };

      rafId = requestAnimationFrame(renderLoop);
      try {
        const blob = await donePromise;
        if (signal?.aborted) throw new Error("Local upscaling cancelled.");
        if (onProgress) onProgress(100);
        return {
          blob,
          width: dstW,
          height: dstH,
          backendUsed,
          elapsedMs: Math.round(performance.now() - started),
          ext: "webm",
        };
      } finally {
        if (rafId) cancelAnimationFrame(rafId);
        if (gpu) gpu.destroy();
      }
    } finally {
      URL.revokeObjectURL(videoUrl);
    }
  };

  window.NovaUpscaler = {
    detectHardware,
    upscaleImage,
    upscaleVideo,
  };
})();
