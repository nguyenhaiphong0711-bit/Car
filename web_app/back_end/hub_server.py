"""Điểm khởi chạy nhanh cho Python Back-End Server (SEPCS Cloud Hub) từ web_app/back_end.

Thư mục này giữ vai trò cổng kiểm tra/khởi chạy tầng Back-End cho Web App.
Toàn bộ mã nguồn máy chủ HTTP (:18891), cầu nối Camera AI, EMQX TLS và Supabase
nằm thống nhất tại `Project/cloud_hub/sepcs_cloud_hub.py` để các script khởi động
(.bat, package.json) dùng chung một bản duy nhất.

Cách chạy:
    python hub_server.py
"""

from __future__ import annotations

import pathlib
import sys

CLOUD_HUB_DIR = pathlib.Path(__file__).resolve().parents[2] / "cloud_hub"
if str(CLOUD_HUB_DIR) not in sys.path:
    sys.path.insert(0, str(CLOUD_HUB_DIR))

from sepcs_cloud_hub import main  # noqa: E402


if __name__ == "__main__":
    main()
