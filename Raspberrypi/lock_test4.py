#!/usr/bin/env python3
"""
K-FIT Local Door Lock Server v4 — Raspberry Pi + Arduino Uno
Zero-delay local Wi-Fi HTTP bridge for Arduino serial relay control.
Keeps Supabase completely untouched so kiosk_relay.py continues working independently.

Endpoints:
  GET  /ping    -> Fast LAN auto-discovery probe
  GET  /status  -> Hardware & serial connection status
  POST /unlock  -> Non-blocking 10s door unlock ('U' -> hold -> 'L')
  POST /lock    -> Immediate manual re-lock ('L')
"""

from flask import Flask, jsonify, request
import serial
import threading
import time
import os

app = Flask(__name__)

SERIAL_PORT = os.environ.get("SERIAL_PORT", "/dev/ttyUSB0")
BAUD_RATE = int(os.environ.get("BAUD_RATE", 9600))
DEFAULT_HOLD_SECONDS = int(os.environ.get("DEFAULT_HOLD_SECONDS", 10))

lock_mutex = threading.Lock()
is_unlocking = False

try:
    ser = serial.Serial(SERIAL_PORT, BAUD_RATE, timeout=1)
    time.sleep(2)  # Wait for Arduino auto-reset on serial initialization
    ser.reset_input_buffer()
    ser.reset_output_buffer()
    print(f"[SYSTEM] Connected to Arduino via USB on {SERIAL_PORT}")
except Exception as e:
    print(f"[ERROR] Could not open serial port {SERIAL_PORT}: {e}")
    ser = None


@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    return response


def execute_unlock_sequence(hold_time: int, source: str, member_name: str):
    global is_unlocking
    with lock_mutex:
        if is_unlocking:
            return
        is_unlocking = True

    label = f"{member_name} via {source}" if member_name else source
    try:
        if ser and ser.is_open:
            ser.reset_input_buffer()
            ser.write(b"U")
            print(f"[HARDWARE] Sent 'U' ({label}) -> Door UNLOCKED ({hold_time}s)...", flush=True)
            time.sleep(hold_time)
            ser.write(b"L")
            print("[HARDWARE] Sent 'L' -> Entry window expired. Door RE-LOCKED.", flush=True)
        else:
            print(f"[SIMULATION] Door UNLOCKED ({label}) for {hold_time}s (Serial offline).", flush=True)
            time.sleep(hold_time)
            print("[SIMULATION] Door RE-LOCKED.", flush=True)
    finally:
        with lock_mutex:
            is_unlocking = False


@app.route("/ping", methods=["GET"])
def ping():
    return jsonify({
        "service": "kfit-door",
        "version": "4.0",
        "status": "ok",
    }), 200


@app.route("/status", methods=["GET"])
def status():
    return jsonify({
        "service": "kfit-door",
        "version": "4.0",
        "is_unlocking": is_unlocking,
        "serial_connected": ser is not None and ser.is_open,
        "port": SERIAL_PORT,
    }), 200


@app.route("/unlock", methods=["GET", "POST"])
def unlock():
    global is_unlocking
    if is_unlocking:
        return jsonify({
            "status": "busy",
            "message": "Door is currently unlocked. Entry window active.",
        }), 429

    hold_seconds = DEFAULT_HOLD_SECONDS
    source = "local_wifi"
    member_name = ""

    if request.is_json:
        req_data = request.get_json(silent=True) or {}
        custom_hold = req_data.get("hold_seconds")
        if isinstance(custom_hold, (int, float)) and 3 <= custom_hold <= 60:
            hold_seconds = int(custom_hold)
        if isinstance(req_data.get("source"), str):
            source = req_data["source"][:40]
        if isinstance(req_data.get("member_name"), str):
            member_name = req_data["member_name"][:80]

    threading.Thread(
        target=execute_unlock_sequence,
        args=(hold_seconds, source, member_name),
        daemon=True,
    ).start()

    return jsonify({
        "status": "success",
        "message": f"Door unlocked. You have {hold_seconds} seconds to enter.",
    }), 200


@app.route("/lock", methods=["GET", "POST"])
def force_lock():
    global is_unlocking
    if ser and ser.is_open:
        ser.write(b"L")
        print("[HARDWARE] Manual force 'L' command sent.", flush=True)
        with lock_mutex:
            is_unlocking = False
        return jsonify({"status": "success", "message": "Manual lock command sent."}), 200
    return jsonify({"status": "error", "message": "Serial port disconnected"}), 500


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port)