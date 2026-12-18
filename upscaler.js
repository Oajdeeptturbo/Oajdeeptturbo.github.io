(() => {
  const SHARPEN_STRENGTH = { low: 0.25, medium: 0.55, high: 0.9 };

  const VERT_SRC = `#version 300 es
    in vec2 aPos;
    out vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  // Bicubic Catmull-Rom + Contrast-Adaptive Edge Sharpening shader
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
    return { webgl2, gpuName, cores };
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

  const upscaleImage = async (file, { maxWidth = 3840, maxHeight = 2160, sharpen = "medium", computeMode = "auto" }) => {
    const started = performance.now();
    const bitmap = await createImageBitmap(file);
    const { width: dstW, height: dstH } = fitTargetDimensions(bitmap.width, bitmap.height, maxWidth, maxHeight);
    const sharpness = SHARPEN_STRENGTH[sharpen] ?? 0.55;

    let backendUsed = "CPU (Canvas2D + Unsharp)";
    let outputCanvas = null;

    if (computeMode !== "cpu") {
      const gpu = createWebGLRenderer(dstW, dstH);
      if (gpu) {
        gpu.draw(bitmap, bitmap.width, bitmap.height, sharpness * 1.4, true);
        outputCanvas = gpu.canvas;
        backendUsed = "GPU (WebGL2 Bicubic + Edge Sharpen)";
      } else if (computeMode === "gpu") {
        bitmap.close();
        throw new Error("WebGL2 GPU is unavailable in this browser. Switch Hardware to Auto or CPU.");
      }
    }

    if (!outputCanvas) {
      const canvas = document.createElement("canvas");
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, dstW, dstH);
      cpuUnsharp(ctx, dstW, dstH, sharpness);
      outputCanvas = canvas;
    }

    bitmap.close();
    const blob = await new Promise((resolve, reject) => {
      outputCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Failed to encode upscaled PNG."))),
        "image/png"
      );
    });

    return {
      blob,
      width: dstW,
      height: dstH,
      backendUsed,
      elapsedMs: Math.round(performance.now() - started),
      ext: "png",
    };
  };

  const upscaleVideo = async (
    file,
    { maxWidth = 3840, maxHeight = 2160, sharpen = "medium", computeMode = "auto", onProgress, signal }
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
    let backendUsed = "CPU (Canvas2D)";

    if (computeMode !== "cpu") {
      gpu = createWebGLRenderer(dstW, dstH);
      if (gpu) {
        backendUsed = "GPU (WebGL2 Shader)";
      } else if (computeMode === "gpu") {
        URL.revokeObjectURL(videoUrl);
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
    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (gpu) gpu.destroy();
      URL.revokeObjectURL(videoUrl);
    };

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
      cleanup();
    }
  };

  window.NovaUpscaler = {
    detectHardware,
    upscaleImage,
    upscaleVideo,
  };
})();
