<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function respond(int $status, array $payload): never {
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    respond(405, ['ok' => false, 'message' => 'Разрешена только отправка формы.']);
}

$ip = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
session_start();
$now = time();
if (isset($_SESSION['last_form_sent']) && $now - (int)$_SESSION['last_form_sent'] < 20) {
    respond(429, ['ok' => false, 'message' => 'Подождите немного перед следующей отправкой.']);
}

$honeypot = trim((string)($_POST['_website'] ?? ''));
if ($honeypot !== '') {
    respond(200, ['ok' => true, 'message' => 'Спасибо! Заявка принята.']);
}

$started = (int)($_POST['_form_started'] ?? 0);
if ($started > 0 && $now - $started < 2) {
    respond(400, ['ok' => false, 'message' => 'Не удалось проверить отправку. Обновите страницу и попробуйте ещё раз.']);
}

$allowed = [];
foreach ($_POST as $key => $value) {
    if (str_starts_with((string)$key, '_')) continue;
    if (is_array($value)) continue;
    $label = trim((string)$key);
    $text = trim((string)$value);
    if ($label === 'Согласие') {
        if ($text !== '') $allowed[] = $label . ': Да';
        continue;
    }
    if ($text !== '') {
        $allowed[] = $label . ': ' . preg_replace('/[\r\n]+/', ' ', $text);
    }
}
if (!$allowed) {
    respond(400, ['ok' => false, 'message' => 'Заполните поля формы.']);
}

$subject = trim((string)($_POST['_subject'] ?? 'Заявка с сайта СТК-ЛИДЕР'));
$subject = preg_replace('/[\r\n]+/', ' ', $subject);
$subject = mb_substr($subject, 0, 120, 'UTF-8');
if ($subject === '') $subject = 'Заявка с сайта СТК-ЛИДЕР';

$body = "Новое обращение с сайта СТК-ЛИДЕР\n";
$body .= "Дата: " . date('d.m.Y H:i:s') . "\n";
$body .= "IP: " . $ip . "\n\n";
$body .= implode("\n", $allowed) . "\n";

$to = 'stk-lider@list.ru';
$fromDomain = preg_replace('/[^a-z0-9.-]/i', '', (string)($_SERVER['HTTP_HOST'] ?? 'localhost'));
$from = 'site-form@' . ($fromDomain !== '' ? $fromDomain : 'localhost');
$encodedSubject = '=?UTF-8?B?' . base64_encode($subject) . '?=';
$headers = [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    'From: СТК-ЛИДЕР <' . $from . '>',
    'X-Mailer: PHP/' . PHP_VERSION
];

$sent = @mail($to, $encodedSubject, $body, implode("\r\n", $headers));
if (!$sent) {
    error_log('STK site form: PHP mail() failed; IP=' . $ip);
    respond(503, ['ok' => false, 'message' => 'Сервер пока не смог отправить письмо. Позвоните нам: +7 (967) 008-88-18.']);
}

$_SESSION['last_form_sent'] = $now;
respond(200, ['ok' => true, 'message' => 'Спасибо! Заявка отправлена. Мы свяжемся с вами.']);
