@echo off
title Push iDroidStack to GitHub & Build IPA
cd /d "%~dp0"
echo ============================================================
echo   iDroidStack — Push to GitHub to Auto-Build iDroidStack.ipa
echo ============================================================
echo.
echo 1) Go to https://github.com/new and create an empty repo named: idroid-stack
echo    (Do NOT check "Add a README" - keep it completely empty!)
echo.
set /p REPO_URL=2) Paste your new GitHub repo URL (e.g. https://github.com/abusalehdp-lgtm/idroid-stack.git): 
if "%REPO_URL%"=="" (
  echo No URL entered. Exiting.
  pause
  exit /b 1
)
git remote remove origin 2>nul
git remote add origin "%REPO_URL%"
git branch -M main
git push -u origin main
echo.
echo ============================================================
echo   DONE! Now open your GitHub repo -> Actions tab ->
echo   Wait 2-3 mins -> Download "iDroidStack-IPA" -> Unzip ->
echo   Install iDroidStack.ipa on iPhone using Sideloadly!
echo ============================================================
pause
