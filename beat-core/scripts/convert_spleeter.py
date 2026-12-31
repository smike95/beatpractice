#!/usr/bin/env python3
"""Makes models/spleeter_5stems_fp16.onnx from Deezer's OFFICIAL Spleeter 5-stem weights (MIT), for the second separation engine.

  pip install tensorflow-cpu onnx onnxruntime numpy
  python3 scripts/convert_spleeter.py models

The weights are read from the official checkpoint and put into an ONNX graph of the same network as Spleeter's
model/functions/unet.py (softmax_unet with ELU: one U-net per instrument, their masks sum to one). TensorFlow is only used to read
the checkpoint. The graph was checked against Spleeter's own code run in TensorFlow: the outputs agree to rounding.
Input  "magnitude" [N, T, 1536, 2]     magnitude of the STFT (4096 / 1024, periodic Hann); N pieces of T frames (T = 512), 2 channels
Output "stems"     [5, N, T, 1536, 2]  estimated magnitude of vocals, piano, drums, bass, other
"""
import os, sys, tarfile, tempfile, urllib.request
import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto

WEIGHTS = "https://github.com/deezer/spleeter/releases/download/v1.4.0/5stems.tar.gz"
INSTRUMENTS = ["vocals", "piano", "drums", "bass", "other"]
F = 1536

def build(read, fp16=True):
    nodes, weights = [], []
    def const(name, a):
        a = np.ascontiguousarray(a.astype(np.float32))
        if fp16 and a.size > 1024:      # half the size on disk; turned back into float32 when the model is loaded
            weights.append(numpy_helper.from_array(a.astype(np.float16), name + "_16"))
            nodes.append(helper.make_node("Cast", [name + "_16"], [name], to=TensorProto.FLOAT))
        else:
            weights.append(numpy_helper.from_array(a, name))
        return name
    def node(op, inputs, name, **attrs):
        nodes.append(helper.make_node(op, inputs, [name], **attrs)); return name
    num = lambda base, i: base if i == 0 else f"{base}_{i}"         # the names Keras gave the layers, in the order of building

    def conv(x, layer, name, strides, pads, dilation=1):
        k = read(f"{layer}/kernel")                                  # [h, w, in, out]
        return node("Conv", [x, const(name + "w", k.transpose(3, 2, 0, 1)), const(name + "b", read(f"{layer}/bias"))], name,
                    strides=[strides] * 2, pads=pads, dilations=[dilation] * 2, kernel_shape=list(k.shape[:2]))
    def deconv(x, layer, name):
        k = read(f"{layer}/kernel")                                  # [h, w, out, in]
        return node("ConvTranspose", [x, const(name + "w", k.transpose(3, 2, 0, 1)), const(name + "b", read(f"{layer}/bias"))], name,
                    strides=[2, 2], pads=[1, 1, 2, 2], kernel_shape=list(k.shape[:2]))
    def norm(x, layer, name):
        parts = [const(f"{name}{v}", read(f"{layer}/{v}")) for v in ("gamma", "beta", "moving_mean", "moving_variance")]
        return node("BatchNormalization", [x] + parts, name, epsilon=1e-3)
    elu = lambda x, name: node("Elu", [x], name, alpha=1.0)

    x = node("Transpose", ["magnitude"], "x", perm=[0, 3, 1, 2])     # [N, 2, T, F]
    logits = []
    for i, instrument in enumerate(INSTRUMENTS):
        p = instrument + "_"
        convs, h = [], x
        for d in range(6):                                           # down: stride 2, TensorFlow's "same" padding (1 before, 2 after)
            c = conv(h, num("conv2d", 7 * i + d), f"{p}c{d}", 2, [1, 1, 2, 2]); convs.append(c)
            if d < 5: h = elu(norm(c, num("batch_normalization", 12 * i + d), f"{p}n{d}"), f"{p}a{d}")
        h = convs[5]
        for u in range(6):                                           # up, joined with the convolution of the same size
            y = elu(deconv(h, num("conv2d_transpose", 6 * i + u), f"{p}t{u}"), f"{p}ta{u}")
            y = norm(y, num("batch_normalization", 12 * i + 6 + u), f"{p}tn{u}")
            h = node("Concat", [convs[4 - u], y], f"{p}m{u}", axis=1) if u < 5 else y
        logits.append(conv(h, num("conv2d", 7 * i + 6), f"{p}last", 1, [3, 3, 3, 3], dilation=2))
    stacked = node("Concat", [node("Unsqueeze", [l, const_int(weights, f"axis{n}", [0])], f"u{n}") for n, l in enumerate(logits)], "stack", axis=0)
    mask = node("Softmax", [stacked], "mask", axis=0)
    masked = node("Mul", [mask, x], "masked")                        # [5, N, 2, T, F]
    node("Transpose", [masked], "stems", perm=[0, 1, 3, 4, 2])
    graph = helper.make_graph(nodes, "spleeter5",
        [helper.make_tensor_value_info("magnitude", TensorProto.FLOAT, ["N", "T", F, 2])],
        [helper.make_tensor_value_info("stems", TensorProto.FLOAT, [5, "N", "T", F, 2])], weights)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 15)])
    model.ir_version = 8
    return model

def const_int(weights, name, values):
    weights.append(numpy_helper.from_array(np.array(values, dtype=np.int64), name)); return name

def main(out_dir):
    out = os.path.join(out_dir, "spleeter_5stems_fp16.onnx")
    if os.path.exists(out) and os.path.getsize(out) > 90_000_000:
        print(out, "is already there"); return
    os.makedirs(out_dir, exist_ok=True)
    import tensorflow as tf
    with tempfile.TemporaryDirectory() as work:
        urllib.request.urlretrieve(WEIGHTS, f"{work}/w.tar.gz")
        with tarfile.open(f"{work}/w.tar.gz") as t:
            t.extractall(work)
        checkpoint = tf.train.load_checkpoint(f"{work}/model")
        model = build(checkpoint.get_tensor)
    onnx.checker.check_model(model)
    onnx.save(model, out + ".part")
    os.replace(out + ".part", out)
    print(out, os.path.getsize(out), "bytes")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "models")
