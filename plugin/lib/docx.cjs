'use strict'

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
const xml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ESC[char])
const paragraphs = (value) =>
  String(value || '')
    .split(/\r?\n/)
    .map(
      (line) =>
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="SimSun" w:eastAsia="SimSun"/><w:sz w:val="21"/></w:rPr><w:t xml:space="preserve">' +
        xml(line) +
        '</w:t></w:r></w:p>',
    )
    .join('')
function row(label, value, labelWidth = 1250) {
  return (
    '<w:tr><w:trPr><w:cantSplit/></w:trPr>' +
    '<w:tc><w:tcPr><w:tcW w:w="' +
    labelWidth +
    '" w:type="dxa"/><w:tcBorders><w:bottom w:val="single" w:sz="4" w:color="808080"/></w:tcBorders></w:tcPr><w:p><w:r><w:rPr><w:rFonts w:ascii="SimSun" w:eastAsia="SimSun"/><w:b/><w:sz w:val="22"/></w:rPr><w:t>' +
    xml(label) +
    '</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:tcPr><w:tcW w:w="7650" w:type="dxa"/><w:tcBorders><w:bottom w:val="single" w:sz="4" w:color="808080"/></w:tcBorders></w:tcPr>' +
    paragraphs(value || ' ').replace(/<w:sz w:val="21"\/>/g, '<w:sz w:val="22"/>') +
    '</w:tc></w:tr>'
  )
}
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}
function storedZip(files) {
  const locals = [], centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name),
      data = Buffer.from(content),
      crc = crc32(data),
      local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    locals.push(local, nameBytes, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(centrals),
    end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}
function createDocx(report) {
  const rows = report.sections.map((section) => row(section.label, section.text)).join('')
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="SimSun" w:eastAsia="SimSun"/><w:b/><w:sz w:val="36"/></w:rPr><w:t>门诊病历（仿真预览）</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>' +
    xml(report.patient.name + ' · ' + report.patient.id + ' · ' + report.generatedAt) +
    '</w:t></w:r></w:p>' +
    '<w:tbl><w:tblPr><w:tblW w:w="8900" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    rows +
    '</w:tbl>' +
    '<w:p><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>' +
    xml(report.notice) +
    '</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="900" w:right="1300" w:bottom="900" w:left="1300"/></w:sectPr></w:body></w:document>'
  return storedZip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': document,
  })
}
module.exports = { createDocx }
