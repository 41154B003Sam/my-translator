@echo off
chcp 65001 >nul
cd /d "%~dp0"
python -c "import webview, pymupdf" 2>nul
if errorlevel 1 (
    echo 正在安裝必要套件 pywebview 與 pymupdf...
    python -m pip install -r requirements.txt
)
start "" pythonw app.py
