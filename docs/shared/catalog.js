/**
 * Databáze referenčních českých bazarových cen a roků vydání
 * nejčastějších CPU, GPU, základních desek a cross/enduro motorek.
 * Slouží jako deterministický fallback v backendu i pro offline PWA analyzátor.
 */

export const CPU_CATALOG = [
  // AMD Ryzen 9000 / 7000 (AM5)
  { id: 'r9-9950x3d', name: 'AMD Ryzen 9 9950X3D', brand: 'AMD', releaseYear: 2025, usedCzk: 14500, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*9|r9)\s*9950x3d/i },
  { id: 'r7-9800x3d', name: 'AMD Ryzen 7 9800X3D', brand: 'AMD', releaseYear: 2024, usedCzk: 10500, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*7|r7)?\s*9800x3d/i },
  { id: 'r7-9700x', name: 'AMD Ryzen 7 9700X', brand: 'AMD', releaseYear: 2024, usedCzk: 6200, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*7|r7)?\s*9700x/i },
  { id: 'r5-9600x', name: 'AMD Ryzen 5 9600X', brand: 'AMD', releaseYear: 2024, usedCzk: 4600, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*5|r5)?\s*9600x/i },
  { id: 'r9-7950x3d', name: 'AMD Ryzen 9 7950X3D', brand: 'AMD', releaseYear: 2023, usedCzk: 11200, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*9|r9)?\s*7950x3d/i },
  { id: 'r9-7900x', name: 'AMD Ryzen 9 7900X', brand: 'AMD', releaseYear: 2022, usedCzk: 7200, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*9|r9)?\s*7900x/i },
  { id: 'r7-7800x3d', name: 'AMD Ryzen 7 7800X3D', brand: 'AMD', releaseYear: 2023, usedCzk: 7600, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*7|r7)?\s*7800x3d/i },
  { id: 'r7-7700x', name: 'AMD Ryzen 7 7700X', brand: 'AMD', releaseYear: 2022, usedCzk: 5100, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*7|r7)?\s*7700x/i },
  { id: 'r7-7700', name: 'AMD Ryzen 7 7700', brand: 'AMD', releaseYear: 2023, usedCzk: 4700, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*7|r7)\s*7700\b/i },
  { id: 'r5-7600x', name: 'AMD Ryzen 5 7600X', brand: 'AMD', releaseYear: 2022, usedCzk: 4000, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*5|r5)?\s*7600x/i },
  { id: 'r5-7600', name: 'AMD Ryzen 5 7600', brand: 'AMD', releaseYear: 2023, usedCzk: 3700, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*5|r5)\s*7600\b/i },
  { id: 'r5-7500f', name: 'AMD Ryzen 5 7500F', brand: 'AMD', releaseYear: 2023, usedCzk: 3200, socket: 'AM5', ddrGen: 'DDR5', regex: /(?:ryzen\s*5|r5)?\s*7500f/i },

  // AMD Ryzen 5000 / 3000 / 2000 / 1000 (AM4)
  { id: 'r7-5800x3d', name: 'AMD Ryzen 7 5800X3D', brand: 'AMD', releaseYear: 2022, usedCzk: 5600, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*5800x3d/i },
  { id: 'r7-5700x3d', name: 'AMD Ryzen 7 5700X3D', brand: 'AMD', releaseYear: 2024, usedCzk: 4500, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*5700x3d/i },
  { id: 'r9-5950x', name: 'AMD Ryzen 9 5950X', brand: 'AMD', releaseYear: 2020, usedCzk: 6200, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*9|r9)?\s*5950x/i },
  { id: 'r9-5900x', name: 'AMD Ryzen 9 5900X', brand: 'AMD', releaseYear: 2020, usedCzk: 4700, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*9|r9)?\s*5900x/i },
  { id: 'r7-5800x', name: 'AMD Ryzen 7 5800X', brand: 'AMD', releaseYear: 2020, usedCzk: 3100, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*5800x\b/i },
  { id: 'r7-5700x', name: 'AMD Ryzen 7 5700X', brand: 'AMD', releaseYear: 2022, usedCzk: 2900, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*5700x\b/i },
  { id: 'r7-5700g', name: 'AMD Ryzen 7 5700G', brand: 'AMD', releaseYear: 2021, usedCzk: 2700, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*5700g\b/i },
  { id: 'r7-5700', name: 'AMD Ryzen 7 5700', brand: 'AMD', releaseYear: 2022, usedCzk: 2500, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)\s*5700\b/i },
  { id: 'r5-5600x', name: 'AMD Ryzen 5 5600X', brand: 'AMD', releaseYear: 2020, usedCzk: 2200, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)?\s*5600x/i },
  { id: 'r5-5600g', name: 'AMD Ryzen 5 5600G', brand: 'AMD', releaseYear: 2021, usedCzk: 1950, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)?\s*5600g/i },
  { id: 'r5-5600', name: 'AMD Ryzen 5 5600', brand: 'AMD', releaseYear: 2022, usedCzk: 2000, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)\s*5600\b/i },
  { id: 'r5-5500', name: 'AMD Ryzen 5 5500', brand: 'AMD', releaseYear: 2022, usedCzk: 1450, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)\s*5500\b/i },
  { id: 'r7-3700x', name: 'AMD Ryzen 7 3700X', brand: 'AMD', releaseYear: 2019, usedCzk: 1850, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*3700x/i },
  { id: 'r7-3800x', name: 'AMD Ryzen 7 3800X', brand: 'AMD', releaseYear: 2019, usedCzk: 2000, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*3800x/i },
  { id: 'r5-3600x', name: 'AMD Ryzen 5 3600X', brand: 'AMD', releaseYear: 2019, usedCzk: 1350, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)?\s*3600x/i },
  { id: 'r5-3600', name: 'AMD Ryzen 5 3600', brand: 'AMD', releaseYear: 2019, usedCzk: 1250, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)\s*3600\b/i },
  { id: 'r5-3500x', name: 'AMD Ryzen 5 3500X', brand: 'AMD', releaseYear: 2019, usedCzk: 1050, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)?\s*3500x/i },
  { id: 'r3-3200g', name: 'AMD Ryzen 3 3200G', brand: 'AMD', releaseYear: 2019, usedCzk: 750, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*3|r3)?\s*3200g/i },
  { id: 'r7-2700x', name: 'AMD Ryzen 7 2700X', brand: 'AMD', releaseYear: 2018, usedCzk: 1400, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*7|r7)?\s*2700x?/i },
  { id: 'r5-2600x', name: 'AMD Ryzen 5 2600X', brand: 'AMD', releaseYear: 2018, usedCzk: 900, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)?\s*2600x/i },
  { id: 'r5-2600', name: 'AMD Ryzen 5 2600', brand: 'AMD', releaseYear: 2018, usedCzk: 800, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)\s*2600\b/i },
  { id: 'r5-1600', name: 'AMD Ryzen 5 1600', brand: 'AMD', releaseYear: 2017, usedCzk: 600, socket: 'AM4', ddrGen: 'DDR4', regex: /(?:ryzen\s*5|r5)\s*1600(?:af|x)?\b/i },

  // Intel Core 14th / 13th / 12th gen (LGA1700)
  { id: 'i9-14900k', name: 'Intel Core i9-14900K', brand: 'Intel', releaseYear: 2023, usedCzk: 9200, socket: 'LGA1700', ddrGen: 'DDR5', regex: /(?:i9[\s\-_]*)?14900(?:k|kf|ks)\b|i9[\s\-_]*14900\b/i },
  { id: 'i7-14700k', name: 'Intel Core i7-14700K', brand: 'Intel', releaseYear: 2023, usedCzk: 6500, socket: 'LGA1700', ddrGen: 'DDR5', regex: /(?:i7[\s\-_]*)?14700(?:k|kf|f)\b|i7[\s\-_]*14700\b/i },
  { id: 'i5-14600k', name: 'Intel Core i5-14600K', brand: 'Intel', releaseYear: 2023, usedCzk: 4400, socket: 'LGA1700', ddrGen: 'DDR5', regex: /(?:i5[\s\-_]*)?14600(?:k|kf)\b/i },
  { id: 'i5-14400f', name: 'Intel Core i5-14400F', brand: 'Intel', releaseYear: 2024, usedCzk: 2950, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?14400f\b|i5[\s\-_]*14400\b/i },
  { id: 'i9-13900k', name: 'Intel Core i9-13900K', brand: 'Intel', releaseYear: 2022, usedCzk: 7800, socket: 'LGA1700', ddrGen: 'DDR5', regex: /(?:i9[\s\-_]*)?13900(?:k|kf|ks)\b|i9[\s\-_]*13900\b/i },
  { id: 'i7-13700k', name: 'Intel Core i7-13700K', brand: 'Intel', releaseYear: 2022, usedCzk: 5500, socket: 'LGA1700', ddrGen: 'DDR5', regex: /(?:i7[\s\-_]*)?13700(?:k|kf|f)\b|i7[\s\-_]*13700\b/i },
  { id: 'i5-13600k', name: 'Intel Core i5-13600K', brand: 'Intel', releaseYear: 2022, usedCzk: 3900, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?13600(?:k|kf)\b/i },
  { id: 'i5-13400f', name: 'Intel Core i5-13400F', brand: 'Intel', releaseYear: 2023, usedCzk: 2550, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?13400f\b|i5[\s\-_]*13400\b/i },
  { id: 'i9-12900k', name: 'Intel Core i9-12900K', brand: 'Intel', releaseYear: 2021, usedCzk: 5900, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i9[\s\-_]*)?12900(?:k|kf|f)\b|i9[\s\-_]*12900\b/i },
  { id: 'i7-12700k', name: 'Intel Core i7-12700K', brand: 'Intel', releaseYear: 2021, usedCzk: 4000, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?12700(?:k|kf)\b/i },
  { id: 'i7-12700f', name: 'Intel Core i7-12700F', brand: 'Intel', releaseYear: 2022, usedCzk: 3500, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?12700f\b|i7[\s\-_]*12700\b/i },
  { id: 'i5-12600k', name: 'Intel Core i5-12600K', brand: 'Intel', releaseYear: 2021, usedCzk: 2950, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?12600(?:k|kf)\b/i },
  { id: 'i5-12400f', name: 'Intel Core i5-12400F', brand: 'Intel', releaseYear: 2022, usedCzk: 2050, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?12400f\b|i5[\s\-_]*12400\b/i },
  { id: 'i3-12100f', name: 'Intel Core i3-12100F', brand: 'Intel', releaseYear: 2022, usedCzk: 1250, socket: 'LGA1700', ddrGen: 'DDR4', regex: /(?:i3[\s\-_]*)?12100f\b|i3[\s\-_]*12100\b/i },

  // Intel Core 11th / 10th gen (LGA1200)
  { id: 'i9-11900k', name: 'Intel Core i9-11900K', brand: 'Intel', releaseYear: 2021, usedCzk: 3600, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i9[\s\-_]*)?11900(?:k|kf|f)\b|i9[\s\-_]*11900\b/i },
  { id: 'i7-11700k', name: 'Intel Core i7-11700K', brand: 'Intel', releaseYear: 2021, usedCzk: 2700, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?11700(?:k|kf|f)\b|i7[\s\-_]*11700\b/i },
  { id: 'i5-11600k', name: 'Intel Core i5-11600K', brand: 'Intel', releaseYear: 2021, usedCzk: 1950, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?11600(?:k|kf)\b/i },
  { id: 'i5-11400f', name: 'Intel Core i5-11400F', brand: 'Intel', releaseYear: 2021, usedCzk: 1550, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?11400f\b|i5[\s\-_]*11400\b/i },
  { id: 'i9-10900k', name: 'Intel Core i9-10900K', brand: 'Intel', releaseYear: 2020, usedCzk: 3400, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i9[\s\-_]*)?10900(?:k|kf|f)\b|i9[\s\-_]*10900\b/i },
  { id: 'i7-10700k', name: 'Intel Core i7-10700K', brand: 'Intel', releaseYear: 2020, usedCzk: 2350, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?10700(?:k|kf|f)\b|i7[\s\-_]*10700\b/i },
  { id: 'i5-10600k', name: 'Intel Core i5-10600K', brand: 'Intel', releaseYear: 2020, usedCzk: 1600, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?10600(?:k|kf)\b/i },
  { id: 'i5-10400f', name: 'Intel Core i5-10400F', brand: 'Intel', releaseYear: 2020, usedCzk: 1350, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?10400f\b|i5[\s\-_]*10400\b/i },
  { id: 'i3-10100f', name: 'Intel Core i3-10100F', brand: 'Intel', releaseYear: 2020, usedCzk: 800, socket: 'LGA1200', ddrGen: 'DDR4', regex: /(?:i3[\s\-_]*)?10100f\b|i3[\s\-_]*10100\b/i },

  // Intel Core 9th / 8th gen (LGA1151 v2)
  { id: 'i9-9900k', name: 'Intel Core i9-9900K', brand: 'Intel', releaseYear: 2018, usedCzk: 3000, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i9[\s\-_]*)?9900(?:k|kf)\b/i },
  { id: 'i7-9700k', name: 'Intel Core i7-9700K', brand: 'Intel', releaseYear: 2018, usedCzk: 1900, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?9700(?:k|kf|f)\b|i7[\s\-_]*9700\b/i },
  { id: 'i5-9600k', name: 'Intel Core i5-9600K', brand: 'Intel', releaseYear: 2018, usedCzk: 1250, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?9600(?:k|kf)\b/i },
  { id: 'i5-9500f', name: 'Intel Core i5-9500F', brand: 'Intel', releaseYear: 2019, usedCzk: 1050, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?9500f\b|i5[\s\-_]*9500\b/i },
  { id: 'i5-9400f', name: 'Intel Core i5-9400F', brand: 'Intel', releaseYear: 2019, usedCzk: 950, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?9400f\b|i5[\s\-_]*9400\b/i },
  { id: 'i7-8700k', name: 'Intel Core i7-8700K', brand: 'Intel', releaseYear: 2017, usedCzk: 1550, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?8700k\b|i7[\s\-_]*8700\b/i },
  { id: 'i5-8600k', name: 'Intel Core i5-8600K', brand: 'Intel', releaseYear: 2017, usedCzk: 1000, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?8600k\b|i5[\s\-_]*8600\b/i },
  { id: 'i5-8400', name: 'Intel Core i5-8400', brand: 'Intel', releaseYear: 2017, usedCzk: 780, socket: 'LGA1151v2', ddrGen: 'DDR4', regex: /i5[\s\-_]*8400\b/i },

  // Intel Core 7th / 6th / 4th gen
  { id: 'i7-7700k', name: 'Intel Core i7-7700K', brand: 'Intel', releaseYear: 2017, usedCzk: 1150, socket: 'LGA1151', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?7700k\b|i7[\s\-_]*7700\b/i },
  { id: 'i5-7600k', name: 'Intel Core i5-7600K', brand: 'Intel', releaseYear: 2017, usedCzk: 650, socket: 'LGA1151', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?7600k\b|i5[\s\-_]*7600\b/i },
  { id: 'i5-7400', name: 'Intel Core i5-7400', brand: 'Intel', releaseYear: 2017, usedCzk: 500, socket: 'LGA1151', ddrGen: 'DDR4', regex: /i5[\s\-_]*7400\b/i },
  { id: 'i7-6700k', name: 'Intel Core i7-6700K', brand: 'Intel', releaseYear: 2015, usedCzk: 900, socket: 'LGA1151', ddrGen: 'DDR4', regex: /(?:i7[\s\-_]*)?6700k\b|i7[\s\-_]*6700\b/i },
  { id: 'i5-6600k', name: 'Intel Core i5-6600K', brand: 'Intel', releaseYear: 2015, usedCzk: 500, socket: 'LGA1151', ddrGen: 'DDR4', regex: /(?:i5[\s\-_]*)?6600k\b|i5[\s\-_]*6600\b/i },
  { id: 'i5-6500', name: 'Intel Core i5-6500', brand: 'Intel', releaseYear: 2015, usedCzk: 400, socket: 'LGA1151', ddrGen: 'DDR4', regex: /i5[\s\-_]*6500\b/i },
  { id: 'i7-4790k', name: 'Intel Core i7-4790K', brand: 'Intel', releaseYear: 2014, usedCzk: 750, socket: 'LGA1150', ddrGen: 'DDR3', regex: /(?:i7[\s\-_]*)?4790k\b|i7[\s\-_]*4790\b/i },
  { id: 'i5-4590', name: 'Intel Core i5-4590', brand: 'Intel', releaseYear: 2014, usedCzk: 320, socket: 'LGA1150', ddrGen: 'DDR3', regex: /i5[\s\-_]*4590\b/i },
  { id: 'i5-4460', name: 'Intel Core i5-4460', brand: 'Intel', releaseYear: 2014, usedCzk: 280, socket: 'LGA1150', ddrGen: 'DDR3', regex: /i5[\s\-_]*4460\b/i }
];

export const GPU_CATALOG = [
  // NVIDIA RTX 50
  { id: 'rtx-5090', name: 'NVIDIA RTX 5090', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 46000, regex: /rtx\s*5090/i },
  { id: 'rtx-5080', name: 'NVIDIA RTX 5080', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 24500, regex: /rtx\s*5080/i },
  { id: 'rtx-5070-ti', name: 'NVIDIA RTX 5070 Ti', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 18000, regex: /rtx\s*5070\s*ti/i },
  { id: 'rtx-5070', name: 'NVIDIA RTX 5070', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 13000, regex: /rtx\s*5070\b/i },
  { id: 'rtx-5060-ti', name: 'NVIDIA RTX 5060 Ti', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 9800, regex: /rtx\s*5060\s*ti/i },
  { id: 'rtx-5060', name: 'NVIDIA RTX 5060', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 7400, regex: /rtx\s*5060\b/i },
  { id: 'rtx-5050', name: 'NVIDIA RTX 5050', brand: 'NVIDIA', releaseYear: 2025, usedCzk: 5400, regex: /rtx\s*5050\b/i },

  // NVIDIA RTX 40
  { id: 'rtx-4090', name: 'NVIDIA RTX 4090', brand: 'NVIDIA', releaseYear: 2022, usedCzk: 33000, regex: /rtx\s*4090/i },
  { id: 'rtx-4080-super', name: 'NVIDIA RTX 4080 Super', brand: 'NVIDIA', releaseYear: 2024, usedCzk: 21000, regex: /rtx\s*4080\s*super/i },
  { id: 'rtx-4080', name: 'NVIDIA RTX 4080', brand: 'NVIDIA', releaseYear: 2022, usedCzk: 19000, regex: /rtx\s*4080\b/i },
  { id: 'rtx-4070-ti-super', name: 'NVIDIA RTX 4070 Ti Super', brand: 'NVIDIA', releaseYear: 2024, usedCzk: 16200, regex: /rtx\s*4070\s*ti\s*super/i },
  { id: 'rtx-4070-ti', name: 'NVIDIA RTX 4070 Ti', brand: 'NVIDIA', releaseYear: 2023, usedCzk: 13800, regex: /rtx\s*4070\s*ti\b/i },
  { id: 'rtx-4070-super', name: 'NVIDIA RTX 4070 Super', brand: 'NVIDIA', releaseYear: 2024, usedCzk: 12800, regex: /rtx\s*4070\s*super/i },
  { id: 'rtx-4070', name: 'NVIDIA RTX 4070', brand: 'NVIDIA', releaseYear: 2023, usedCzk: 10800, regex: /rtx\s*4070\b/i },
  { id: 'rtx-4060-ti-16', name: 'NVIDIA RTX 4060 Ti 16GB', brand: 'NVIDIA', releaseYear: 2023, usedCzk: 8200, regex: /rtx\s*4060\s*ti\s*16\s*gb/i },
  { id: 'rtx-4060-ti', name: 'NVIDIA RTX 4060 Ti', brand: 'NVIDIA', releaseYear: 2023, usedCzk: 7000, regex: /rtx\s*4060\s*ti\b/i },
  { id: 'rtx-4060', name: 'NVIDIA RTX 4060', brand: 'NVIDIA', releaseYear: 2023, usedCzk: 5600, regex: /rtx\s*4060\b/i },

  // NVIDIA RTX 30
  { id: 'rtx-3090-ti', name: 'NVIDIA RTX 3090 Ti', brand: 'NVIDIA', releaseYear: 2022, usedCzk: 15800, regex: /rtx\s*3090\s*ti/i },
  { id: 'rtx-3090', name: 'NVIDIA RTX 3090', brand: 'NVIDIA', releaseYear: 2020, usedCzk: 14000, regex: /rtx\s*3090\b/i },
  { id: 'rtx-3080-ti', name: 'NVIDIA RTX 3080 Ti', brand: 'NVIDIA', releaseYear: 2021, usedCzk: 11800, regex: /rtx\s*3080\s*ti/i },
  { id: 'rtx-3080', name: 'NVIDIA RTX 3080', brand: 'NVIDIA', releaseYear: 2020, usedCzk: 10500, regex: /rtx\s*3080\b/i },
  { id: 'rtx-3070-ti', name: 'NVIDIA RTX 3070 Ti', brand: 'NVIDIA', releaseYear: 2021, usedCzk: 6600, regex: /rtx\s*3070\s*ti/i },
  { id: 'rtx-3070', name: 'NVIDIA RTX 3070', brand: 'NVIDIA', releaseYear: 2020, usedCzk: 5700, regex: /rtx\s*3070\b/i },
  { id: 'rtx-3060-ti', name: 'NVIDIA RTX 3060 Ti', brand: 'NVIDIA', releaseYear: 2020, usedCzk: 5100, regex: /rtx\s*3060\s*ti/i },
  { id: 'rtx-3060', name: 'NVIDIA RTX 3060', brand: 'NVIDIA', releaseYear: 2021, usedCzk: 4400, regex: /rtx\s*3060\b/i },
  { id: 'rtx-3050', name: 'NVIDIA RTX 3050', brand: 'NVIDIA', releaseYear: 2022, usedCzk: 2900, regex: /rtx\s*3050\b/i },

  // NVIDIA RTX 20
  { id: 'rtx-2080-ti', name: 'NVIDIA RTX 2080 Ti', brand: 'NVIDIA', releaseYear: 2018, usedCzk: 5800, regex: /rtx\s*2080\s*ti/i },
  { id: 'rtx-2080-super', name: 'NVIDIA RTX 2080 Super', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 4500, regex: /rtx\s*2080\s*super/i },
  { id: 'rtx-2080', name: 'NVIDIA RTX 2080', brand: 'NVIDIA', releaseYear: 2018, usedCzk: 4000, regex: /rtx\s*2080\b/i },
  { id: 'rtx-2070-super', name: 'NVIDIA RTX 2070 Super', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 3800, regex: /rtx\s*2070\s*super/i },
  { id: 'rtx-2070', name: 'NVIDIA RTX 2070', brand: 'NVIDIA', releaseYear: 2018, usedCzk: 3300, regex: /rtx\s*2070\b/i },
  { id: 'rtx-2060-super', name: 'NVIDIA RTX 2060 Super', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 3200, regex: /rtx\s*2060\s*super/i },
  { id: 'rtx-2060', name: 'NVIDIA RTX 2060', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 2700, regex: /rtx\s*2060\b/i },

  // NVIDIA GTX 16 / 10 / 9
  { id: 'gtx-1660-ti', name: 'NVIDIA GTX 1660 Ti', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 2300, regex: /gtx\s*1660\s*ti/i },
  { id: 'gtx-1660-super', name: 'NVIDIA GTX 1660 Super', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 2250, regex: /gtx\s*1660\s*(?:super|s\b)/i },
  { id: 'gtx-1660', name: 'NVIDIA GTX 1660', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 1850, regex: /gtx\s*1660\b/i },
  { id: 'gtx-1650-super', name: 'NVIDIA GTX 1650 Super', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 1550, regex: /gtx\s*1650\s*super/i },
  { id: 'gtx-1650', name: 'NVIDIA GTX 1650', brand: 'NVIDIA', releaseYear: 2019, usedCzk: 1250, regex: /gtx\s*1650\b/i },
  { id: 'gtx-1080-ti', name: 'NVIDIA GTX 1080 Ti', brand: 'NVIDIA', releaseYear: 2017, usedCzk: 3400, regex: /gtx\s*1080\s*ti/i },
  { id: 'gtx-1080', name: 'NVIDIA GTX 1080', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 2200, regex: /gtx\s*1080\b/i },
  { id: 'gtx-1070-ti', name: 'NVIDIA GTX 1070 Ti', brand: 'NVIDIA', releaseYear: 2017, usedCzk: 1950, regex: /gtx\s*1070\s*ti/i },
  { id: 'gtx-1070', name: 'NVIDIA GTX 1070', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 1650, regex: /gtx\s*1070\b/i },
  { id: 'gtx-1060-6', name: 'NVIDIA GTX 1060 6GB', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 1250, regex: /gtx\s*1060\s*6\s*gb/i },
  { id: 'gtx-1060-3', name: 'NVIDIA GTX 1060 3GB', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 850, regex: /gtx\s*1060\s*3\s*gb/i },
  { id: 'gtx-1060', name: 'NVIDIA GTX 1060', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 1100, regex: /gtx\s*1060\b/i },
  { id: 'gtx-1050-ti', name: 'NVIDIA GTX 1050 Ti', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 900, regex: /gtx\s*1050\s*ti/i },
  { id: 'gtx-1050', name: 'NVIDIA GTX 1050', brand: 'NVIDIA', releaseYear: 2016, usedCzk: 650, regex: /gtx\s*1050\b/i },
  { id: 'gtx-980-ti', name: 'NVIDIA GTX 980 Ti', brand: 'NVIDIA', releaseYear: 2015, usedCzk: 1400, regex: /gtx\s*980\s*ti/i },
  { id: 'gtx-980', name: 'NVIDIA GTX 980', brand: 'NVIDIA', releaseYear: 2014, usedCzk: 1050, regex: /gtx\s*980\b/i },
  { id: 'gtx-970', name: 'NVIDIA GTX 970', brand: 'NVIDIA', releaseYear: 2014, usedCzk: 800, regex: /gtx\s*970\b/i },
  { id: 'gtx-960', name: 'NVIDIA GTX 960', brand: 'NVIDIA', releaseYear: 2015, usedCzk: 600, regex: /gtx\s*960\b/i },
  { id: 'gt-1030', name: 'NVIDIA GT 1030', brand: 'NVIDIA', releaseYear: 2017, usedCzk: 550, regex: /gt\s*1030\b/i },

  // AMD Radeon RX
  { id: 'rx-9070-xt', name: 'AMD Radeon RX 9070 XT', brand: 'AMD', releaseYear: 2025, usedCzk: 14500, regex: /rx\s*9070\s*xt/i },
  { id: 'rx-9070', name: 'AMD Radeon RX 9070', brand: 'AMD', releaseYear: 2025, usedCzk: 12000, regex: /rx\s*9070\b/i },
  { id: 'rx-7900-xtx', name: 'AMD Radeon RX 7900 XTX', brand: 'AMD', releaseYear: 2022, usedCzk: 18000, regex: /rx\s*7900\s*xtx/i },
  { id: 'rx-7900-xt', name: 'AMD Radeon RX 7900 XT', brand: 'AMD', releaseYear: 2022, usedCzk: 13500, regex: /rx\s*7900\s*xt\b/i },
  { id: 'rx-7800-xt', name: 'AMD Radeon RX 7800 XT', brand: 'AMD', releaseYear: 2023, usedCzk: 9800, regex: /rx\s*7800\s*xt/i },
  { id: 'rx-7700-xt', name: 'AMD Radeon RX 7700 XT', brand: 'AMD', releaseYear: 2023, usedCzk: 7800, regex: /rx\s*7700\s*xt/i },
  { id: 'rx-7600', name: 'AMD Radeon RX 7600', brand: 'AMD', releaseYear: 2023, usedCzk: 4600, regex: /rx\s*7600\b/i },
  { id: 'rx-6900-xt', name: 'AMD Radeon RX 6900 XT', brand: 'AMD', releaseYear: 2020, usedCzk: 9200, regex: /rx\s*6900\s*xt/i },
  { id: 'rx-6800-xt', name: 'AMD Radeon RX 6800 XT', brand: 'AMD', releaseYear: 2020, usedCzk: 7900, regex: /rx\s*6800\s*xt/i },
  { id: 'rx-6800', name: 'AMD Radeon RX 6800', brand: 'AMD', releaseYear: 2020, usedCzk: 6900, regex: /rx\s*6800\b/i },
  { id: 'rx-6750-xt', name: 'AMD Radeon RX 6750 XT', brand: 'AMD', releaseYear: 2022, usedCzk: 5600, regex: /rx\s*6750\s*xt/i },
  { id: 'rx-6700-xt', name: 'AMD Radeon RX 6700 XT', brand: 'AMD', releaseYear: 2021, usedCzk: 5300, regex: /rx\s*6700\s*xt/i },
  { id: 'rx-6650-xt', name: 'AMD Radeon RX 6650 XT', brand: 'AMD', releaseYear: 2022, usedCzk: 4000, regex: /rx\s*6650\s*xt/i },
  { id: 'rx-6600-xt', name: 'AMD Radeon RX 6600 XT', brand: 'AMD', releaseYear: 2021, usedCzk: 3700, regex: /rx\s*6600\s*xt/i },
  { id: 'rx-6600', name: 'AMD Radeon RX 6600', brand: 'AMD', releaseYear: 2021, usedCzk: 3200, regex: /rx\s*6600\b/i },
  { id: 'rx-6500-xt', name: 'AMD Radeon RX 6500 XT', brand: 'AMD', releaseYear: 2022, usedCzk: 1850, regex: /rx\s*6500\s*xt/i },
  { id: 'rx-vega-64', name: 'AMD Radeon RX Vega 64', brand: 'AMD', releaseYear: 2017, usedCzk: 2200, regex: /vega\s*64/i },
  { id: 'rx-vega-56', name: 'AMD Radeon RX Vega 56', brand: 'AMD', releaseYear: 2017, usedCzk: 1950, regex: /vega\s*56/i },
  { id: 'rx-5700-xt', name: 'AMD Radeon RX 5700 XT', brand: 'AMD', releaseYear: 2019, usedCzk: 2950, regex: /rx\s*5700\s*xt/i },
  { id: 'rx-5700', name: 'AMD Radeon RX 5700', brand: 'AMD', releaseYear: 2019, usedCzk: 2550, regex: /rx\s*5700\b/i },
  { id: 'rx-5600-xt', name: 'AMD Radeon RX 5600 XT', brand: 'AMD', releaseYear: 2020, usedCzk: 2250, regex: /rx\s*5600\s*xt/i },
  { id: 'rx-5500-xt', name: 'AMD Radeon RX 5500 XT', brand: 'AMD', releaseYear: 2019, usedCzk: 1700, regex: /rx\s*5500\s*xt/i },
  { id: 'rx-590', name: 'AMD Radeon RX 590', brand: 'AMD', releaseYear: 2018, usedCzk: 1350, regex: /rx\s*590\b/i },
  { id: 'rx-580', name: 'AMD Radeon RX 580', brand: 'AMD', releaseYear: 2017, usedCzk: 1150, regex: /rx\s*580\b/i },
  { id: 'rx-570', name: 'AMD Radeon RX 570', brand: 'AMD', releaseYear: 2017, usedCzk: 850, regex: /rx\s*570\b/i },
  { id: 'rx-480', name: 'AMD Radeon RX 480', brand: 'AMD', releaseYear: 2016, usedCzk: 750, regex: /rx\s*480\b/i },
  { id: 'rx-470', name: 'AMD Radeon RX 470', brand: 'AMD', releaseYear: 2016, usedCzk: 600, regex: /rx\s*470\b/i },

  // Intel Arc
  { id: 'arc-b580', name: 'Intel Arc B580', brand: 'Intel', releaseYear: 2024, usedCzk: 5200, regex: /arc\s*b580/i },
  { id: 'arc-a770', name: 'Intel Arc A770', brand: 'Intel', releaseYear: 2022, usedCzk: 4400, regex: /arc\s*a770/i },
  { id: 'arc-a750', name: 'Intel Arc A750', brand: 'Intel', releaseYear: 2022, usedCzk: 3400, regex: /arc\s*a750/i }
];

export const MOTHERBOARD_CATALOG = [
  { chipset: 'X670', socket: 'AM5', usedCzk: 3900, regex: /\bx670e?\b/i },
  { chipset: 'B650', socket: 'AM5', usedCzk: 2550, regex: /\bb650e?\b/i },
  { chipset: 'A620', socket: 'AM5', usedCzk: 1450, regex: /\ba620\b/i },
  { chipset: 'Z790', socket: 'LGA1700', usedCzk: 3400, regex: /\bz790\b/i },
  { chipset: 'B760', socket: 'LGA1700', usedCzk: 2100, regex: /\bb760\b/i },
  { chipset: 'Z690', socket: 'LGA1700', usedCzk: 2500, regex: /\bz690\b/i },
  { chipset: 'B660', socket: 'LGA1700', usedCzk: 1650, regex: /\bb660\b/i },
  { chipset: 'H610', socket: 'LGA1700', usedCzk: 1000, regex: /\bh610\b/i },
  { chipset: 'X570', socket: 'AM4', usedCzk: 2300, regex: /\bx570\b/i },
  { chipset: 'B550', socket: 'AM4', usedCzk: 1650, regex: /\bb550\b/i },
  { chipset: 'A520', socket: 'AM4', usedCzk: 950, regex: /\ba520\b/i },
  { chipset: 'B450', socket: 'AM4', usedCzk: 1150, regex: /\bb450\b/i },
  { chipset: 'A320', socket: 'AM4', usedCzk: 650, regex: /\ba320\b/i },
  { chipset: 'Z590', socket: 'LGA1200', usedCzk: 1850, regex: /\bz590\b/i },
  { chipset: 'B560', socket: 'LGA1200', usedCzk: 1350, regex: /\bb560\b/i },
  { chipset: 'Z490', socket: 'LGA1200', usedCzk: 1650, regex: /\bz490\b/i },
  { chipset: 'B460', socket: 'LGA1200', usedCzk: 1100, regex: /\bb460\b/i },
  { chipset: 'H410', socket: 'LGA1200', usedCzk: 750, regex: /\bh410\b/i },
  { chipset: 'Z390', socket: 'LGA1151v2', usedCzk: 1550, regex: /\bz390\b/i },
  { chipset: 'Z370', socket: 'LGA1151v2', usedCzk: 1250, regex: /\bz370\b/i },
  { chipset: 'B360', socket: 'LGA1151v2', usedCzk: 950, regex: /\bb360\b/i },
  { chipset: 'Z270', socket: 'LGA1151', usedCzk: 1000, regex: /\bz270\b/i },
  { chipset: 'Z170', socket: 'LGA1151', usedCzk: 850, regex: /\bz170\b/i },
  { chipset: 'B250', socket: 'LGA1151', usedCzk: 700, regex: /\bb250\b/i },
  { chipset: 'H110', socket: 'LGA1151', usedCzk: 500, regex: /\bh110\b/i },
  { chipset: 'Z97', socket: 'LGA1150', usedCzk: 900, regex: /\bz97\b/i },
  { chipset: 'H81', socket: 'LGA1150', usedCzk: 450, regex: /\bh81\b/i }
];

export const SOCKET_BASELINE_MB_CZK = {
  AM5: 2200,
  LGA1700: 1500,
  AM4: 1100,
  LGA1200: 1150,
  LGA1151v2: 950,
  LGA1151: 650,
  LGA1150: 450
};

/**
 * Referenční ceník bazarových monitorů v ČR (dle velikosti, rozlišení a typu panelu).
 */
export const MONITOR_CATALOG = [
  { id: 'oled-42-plus', name: 'OLED 42–49" herní monitor', tier: 'oled-42', usedCzk: 16500 },
  { id: 'oled-32-4k', name: 'OLED / QD-OLED 32" 4K monitor', tier: 'oled-32', usedCzk: 14500 },
  { id: 'oled-34-uw', name: 'OLED / QD-OLED 34" UWQHD monitor', tier: 'oled-34', usedCzk: 11200 },
  { id: 'oled-27-qhd', name: 'OLED / QD-OLED 27" QHD monitor', tier: 'oled-27', usedCzk: 8000 },
  { id: 'lcd-27-32-4k-high', name: '27–32" 4K 144Hz+ IPS monitor', tier: 'lcd-4k-fast', usedCzk: 6200 },
  { id: 'lcd-34-uw', name: '34" Ultrawide VA/IPS monitor', tier: 'lcd-34', usedCzk: 4600 },
  { id: 'lcd-240plus', name: '24–27" 240Hz+ IPS/TN monitor', tier: 'lcd-240hz', usedCzk: 3800 },
  { id: 'lcd-27-qhd', name: '27" QHD 144–180Hz monitor', tier: 'lcd-27-qhd', usedCzk: 3400 },
  { id: 'lcd-basic-4k', name: '27–32" 4K 60Hz monitor', tier: 'lcd-4k-60', usedCzk: 3100 },
  { id: 'lcd-fhd-office', name: '24–27" Full HD monitor', tier: 'lcd-fhd', usedCzk: 1900 }
];

/**
 * Realistický referenční ceník cross / enduro motorek v ČR (kotevní rok 2024, kalibrováno dle Bazoš/Sbazar 2026).
 */
export const MOTO_CATALOG = [
  {
    brand: 'KTM',
    priority: true,
    models: [
      { code: 'EXC-F', type: 'enduro', regex: /\bexc[\s\-]?f\b|\bexcf\b|\bexc\s*\d{3}[\s\-]?f\b/i, base2024: { 250: 162000, 350: 172000, 450: 176000, 500: 182000 } },
      { code: 'EXC', type: 'enduro', regex: /\bexc\b/i, base2024: { 125: 138000, 150: 145000, 250: 172000, 300: 184000, 350: 172000, 450: 176000, 500: 182000 } },
      { code: 'XC-W', type: 'enduro', regex: /\bxc[\s\-]?w\b/i, base2024: { 150: 142000, 250: 162000, 300: 172000 } },
      { code: 'SX-F', type: 'mx', regex: /\bsx[\s\-]?f\b|\bsxf\b|\bsx\s*\d{3}[\s\-]?f\b/i, base2024: { 250: 132000, 350: 140000, 450: 144000 } },
      { code: 'SX', type: 'mx', regex: /\bsx\b/i, base2024: { 50: 56000, 65: 68000, 85: 85000, 125: 115000, 150: 122000, 250: 132000, 350: 140000, 450: 144000 } }
    ]
  },
  {
    brand: 'Husqvarna',
    priority: true,
    models: [
      { code: 'FE', type: 'enduro', regex: /\bfe\s*\d{3}\b/i, base2024: { 250: 158000, 350: 168000, 450: 172000, 501: 178000 } },
      { code: 'TE', type: 'enduro', regex: /\bte\s*\d{3}\b/i, base2024: { 150: 142000, 250: 168000, 300: 180000 } },
      { code: 'FC', type: 'mx', regex: /\bfc\s*\d{3}\b/i, base2024: { 250: 128000, 350: 136000, 450: 140000 } },
      { code: 'TC', type: 'mx', regex: /\btc\s*\d{2,3}\b/i, base2024: { 50: 54000, 65: 66000, 85: 82000, 125: 112000, 250: 128000 } }
    ]
  },
  {
    brand: 'GasGas',
    priority: true,
    models: [
      { code: 'EC', type: 'enduro', regex: /\bec\s*\d{3}\b/i, base2024: { 250: 152000, 300: 164000, 350: 160000, 450: 165000 } },
      { code: 'MC', type: 'mx', regex: /\bmc\s*\d{2,3}f?\b/i, base2024: { 50: 52000, 65: 64000, 85: 79000, 125: 108000, 250: 122000, 350: 128000, 450: 134000 } }
    ]
  },
  {
    brand: 'Honda',
    priority: true,
    models: [
      { code: 'CRF', type: 'mx', regex: /\bcrf\s*\d{2,3}[rx]?\b|\bcrf\b/i, base2024: { 150: 76000, 250: 118000, 300: 122000, 450: 128000 } },
      { code: 'CR', type: 'mx', regex: /\bcr\s*(?:85|125|250|500)\b/i, base2024: { 85: 62000, 125: 90000, 250: 102000 } }
    ]
  },
  {
    brand: 'Yamaha',
    priority: true,
    models: [
      { code: 'WR', type: 'enduro', regex: /\bwr\s*(?:125|250|450)f?\b/i, base2024: { 125: 82000, 250: 138000, 450: 148000 } },
      { code: 'YZ-F', type: 'mx', regex: /\byz\s*\d{2,3}\s*f\b|\byzf\s*\d{3}\b/i, base2024: { 250: 122000, 450: 132000 } },
      { code: 'YZ', type: 'mx', regex: /\byz\s*(?:65|85|125|250)x?\b/i, base2024: { 65: 60000, 85: 76000, 125: 108000, 250: 122000 } }
    ]
  },
  {
    brand: 'Kawasaki',
    priority: false,
    models: [
      { code: 'KX-F', type: 'mx', regex: /\bkx\s*\d{2,3}f?\b|\bkxf\s*\d{3}\b/i, base2024: { 65: 58000, 85: 74000, 125: 98000, 250: 115000, 450: 124000 } }
    ]
  },
  {
    brand: 'Suzuki',
    priority: false,
    models: [
      { code: 'RM-Z', type: 'mx', regex: /\brm[\s\-]?z?\s*\d{2,3}\b/i, base2024: { 85: 68000, 125: 90000, 250: 105000, 450: 115000 } }
    ]
  },
  {
    brand: 'Beta',
    priority: false,
    models: [
      { code: 'RR', type: 'enduro', regex: /\brr\s*\d{3}\b/i, base2024: { 125: 124000, 200: 134000, 250: 146000, 300: 155000, 350: 155000, 390: 158000, 430: 160000, 480: 162000 } }
    ]
  },
  {
    brand: 'Fantic',
    priority: false,
    models: [
      { code: 'XEF', type: 'enduro', regex: /\bxef\s*\d{2,3}\b/i, base2024: { 125: 76000, 250: 125000, 450: 145000 } },
      { code: 'XE', type: 'enduro', regex: /\bxe\s*\d{2,3}\b/i, base2024: { 125: 125000 } },
      { code: 'XX', type: 'mx', regex: /\bxx\s*\d{2,3}f?\b/i, base2024: { 125: 112000, 250: 128000 } }
    ]
  }
];
