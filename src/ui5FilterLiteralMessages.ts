import type { Ui5AdditionalMessageLanguage, Ui5MessageLanguage } from '@ui5-vue/core/ui5Messages'
import type { ODataFilterLiteralError } from './model'
import { resolveUi5Messages } from '@ui5-vue/core/ui5Messages'

type FilterLiteralKind = ODataFilterLiteralError['kind']
type FilterLiteralMessages = Record<FilterLiteralKind, string>

const base = {
  en: { number: 'Enter a valid number.', boolean: 'Enter true or false.', guid: 'Enter a valid GUID.', date: 'Enter a date in YYYY-MM-DD format.', dateTime: 'Enter an ISO date and time.' },
  de: { number: 'Geben Sie eine gültige Zahl ein.', boolean: 'Geben Sie true oder false ein.', guid: 'Geben Sie eine gültige GUID ein.', date: 'Geben Sie ein Datum im Format YYYY-MM-DD ein.', dateTime: 'Geben Sie Datum und Uhrzeit im ISO-Format ein.' },
  fr: { number: 'Saisissez un nombre valide.', boolean: 'Saisissez true ou false.', guid: 'Saisissez un GUID valide.', date: 'Saisissez une date au format YYYY-MM-DD.', dateTime: 'Saisissez une date et une heure au format ISO.' },
  it: { number: 'Inserisci un numero valido.', boolean: 'Inserisci true o false.', guid: 'Inserisci un GUID valido.', date: 'Inserisci una data nel formato YYYY-MM-DD.', dateTime: 'Inserisci una data e un’ora nel formato ISO.' },
} satisfies Record<Ui5MessageLanguage, FilterLiteralMessages>

const additional = {
  'ar': { number: 'أدخل رقمًا صالحًا.', boolean: 'أدخل true أو false.', guid: 'أدخل معرّف GUID صالحًا.', date: 'أدخل تاريخًا بالتنسيق YYYY-MM-DD.', dateTime: 'أدخل تاريخًا ووقتًا بتنسيق ISO.' },
  'es': { number: 'Introduzca un número válido.', boolean: 'Introduzca true o false.', guid: 'Introduzca un GUID válido.', date: 'Introduzca una fecha en formato YYYY-MM-DD.', dateTime: 'Introduzca una fecha y hora en formato ISO.' },
  'id': { number: 'Masukkan angka yang valid.', boolean: 'Masukkan true atau false.', guid: 'Masukkan GUID yang valid.', date: 'Masukkan tanggal dalam format YYYY-MM-DD.', dateTime: 'Masukkan tanggal dan waktu dalam format ISO.' },
  'ja': { number: '有効な数値を入力してください。', boolean: 'true または false を入力してください。', guid: '有効な GUID を入力してください。', date: '日付を YYYY-MM-DD 形式で入力してください。', dateTime: '日付と時刻を ISO 形式で入力してください。' },
  'ka': { number: 'შეიყვანეთ მართებული რიცხვი.', boolean: 'შეიყვანეთ true ან false.', guid: 'შეიყვანეთ მართებული GUID.', date: 'შეიყვანეთ თარიღი ფორმატით YYYY-MM-DD.', dateTime: 'შეიყვანეთ თარიღი და დრო ISO ფორმატით.' },
  'ko': { number: '유효한 숫자를 입력하십시오.', boolean: 'true 또는 false를 입력하십시오.', guid: '유효한 GUID를 입력하십시오.', date: 'YYYY-MM-DD 형식으로 날짜를 입력하십시오.', dateTime: 'ISO 형식으로 날짜와 시간을 입력하십시오.' },
  'pl': { number: 'Wprowadź prawidłową liczbę.', boolean: 'Wprowadź true lub false.', guid: 'Wprowadź prawidłowy identyfikator GUID.', date: 'Wprowadź datę w formacie YYYY-MM-DD.', dateTime: 'Wprowadź datę i godzinę w formacie ISO.' },
  'pt-br': { number: 'Insira um número válido.', boolean: 'Insira true ou false.', guid: 'Insira um GUID válido.', date: 'Insira uma data no formato YYYY-MM-DD.', dateTime: 'Insira uma data e hora no formato ISO.' },
  'ru': { number: 'Введите допустимое число.', boolean: 'Введите true или false.', guid: 'Введите допустимый GUID.', date: 'Введите дату в формате YYYY-MM-DD.', dateTime: 'Введите дату и время в формате ISO.' },
  'tr': { number: 'Geçerli bir sayı girin.', boolean: 'true veya false girin.', guid: 'Geçerli bir GUID girin.', date: 'YYYY-MM-DD biçiminde bir tarih girin.', dateTime: 'ISO biçiminde tarih ve saat girin.' },
  'uk': { number: 'Введіть дійсне число.', boolean: 'Введіть true або false.', guid: 'Введіть дійсний GUID.', date: 'Введіть дату у форматі YYYY-MM-DD.', dateTime: 'Введіть дату й час у форматі ISO.' },
  'uz': { number: 'Yaroqli son kiriting.', boolean: 'true yoki false kiriting.', guid: 'Yaroqli GUID kiriting.', date: 'Sanani YYYY-MM-DD formatida kiriting.', dateTime: 'Sana va vaqtni ISO formatida kiriting.' },
  'vi': { number: 'Nhập một số hợp lệ.', boolean: 'Nhập true hoặc false.', guid: 'Nhập GUID hợp lệ.', date: 'Nhập ngày theo định dạng YYYY-MM-DD.', dateTime: 'Nhập ngày và giờ theo định dạng ISO.' },
  'zh-cn': { number: '请输入有效的数字。', boolean: '请输入 true 或 false。', guid: '请输入有效的 GUID。', date: '请使用 YYYY-MM-DD 格式输入日期。', dateTime: '请使用 ISO 格式输入日期和时间。' },
} satisfies Record<Ui5AdditionalMessageLanguage, FilterLiteralMessages>

export function getUi5FilterLiteralMessage(error: ODataFilterLiteralError, language?: string) {
  return resolveUi5Messages<FilterLiteralKind>(base, language, additional)[error.kind]
}
