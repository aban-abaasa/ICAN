/**
 * SmartTransactionEntry - Direct Text Input Recording
 * Minimal UI - just text input with OK button for quick transaction logging
 * User types directly, smart detection happens in background
 */

import React, { useState, useRef, useEffect } from 'react';
import { Send, Check, DollarSign, Briefcase, Loader, Mic, MicOff, Calendar, Paperclip, X } from 'lucide-react';
import { analyzeTransactionWithAI } from '../services/accountingAIService';
import { getAllAccessibleBusinessProfiles } from '../services/pitchingService';
import { supabase } from '../lib/supabase/client';
import { uploadToR2 } from '../services/r2StorageService';
import { RECEIPT_FOLDER, RECEIPT_MAX_BYTES, compressReceiptImage } from '../utils/transactionReceipt';
import QrPaymentPanel from './QrPaymentPanel';


export const SmartTransactionEntry = ({ isOpen = false, transactionType = null, preselectedBusinessProfileId = null, onClose = null, onSubmit = null, onQrPaid = null, prefillText = '', fullPage = false }) => {
  const [textInput, setTextInput] = useState('');
  const [parsedData, setParsedData] = useState(null);
  const [aiAnalysis, setAiAnalysis] = useState(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  // Allow user to override/select transaction mode (business/personal)
  const [selectedMode, setSelectedMode] = useState(transactionType || 'personal');
  const [showModeSelector, setShowModeSelector] = useState(!transactionType); // Show selector if no transactionType
  const inputRef = useRef(null);

  // ── Business profile tagging — required so this entry feeds PitchIn's
  // live share valuation (fn_get_business_ican_financials filters by it) ──
  const [businessProfiles, setBusinessProfiles] = useState([]);
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [selectedBusinessProfileId, setSelectedBusinessProfileId] = useState('');

  // ── Voice recognition state ──
  const [isListening, setIsListening] = useState(false);
  const [voiceInterim, setVoiceInterim] = useState('');
  const recognitionRef = useRef(null);
  const voiceTranscriptRef = useRef('');
  const voiceSupported = !!(window.SpeechRecognition || window.webkitSpeechRecognition);

  // ── Quick Entry Tab state ──
  const [quickMode, setQuickMode] = useState('free'); // 'free' | 'sold' | 'bought' | 'qr'

  // ── Backdating — lets the user record a transaction under a past date
  // instead of always "now", so manual entries can match when the money
  // actually moved (e.g. catching up on last week's sales) ──
  const todayStr = () => new Date().toISOString().split('T')[0];
  const [transactionDate, setTransactionDate] = useState(todayStr());
  // Optional proof: a photo of the receipt, uploaded through the existing R2
  // flow on submit and stored on the entry as metadata.receipt_url.
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptPreview, setReceiptPreview] = useState(null);
  const [receiptError, setReceiptError] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const receiptInputRef = useRef(null);

  const clearReceipt = () => {
    if (receiptPreview) URL.revokeObjectURL(receiptPreview);
    setReceiptFile(null);
    setReceiptPreview(null);
    setReceiptError('');
  };

  const handleReceiptPicked = (event) => {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    if (!/^image\//i.test(picked.type)) { setReceiptError('Choose a photo of the receipt (JPG, PNG or WebP).'); return; }
    if (picked.size > RECEIPT_MAX_BYTES) { setReceiptError('That image is too large (max 8 MB).'); return; }
    if (receiptPreview) URL.revokeObjectURL(receiptPreview);
    setReceiptError('');
    setReceiptFile(picked);
    setReceiptPreview(URL.createObjectURL(picked));
  };

  const startVoiceRecognition = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    const recognition = new SR();
    recognitionRef.current = recognition;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    voiceTranscriptRef.current = '';

    recognition.onstart = () => { setIsListening(true); setVoiceInterim(''); };

    recognition.onresult = (e) => {
      let interim = '';
      let final = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      if (final) voiceTranscriptRef.current += final;
      // Show combined final+interim so user sees their words live
      const combined = (voiceTranscriptRef.current + ' ' + interim).trim();
      setVoiceInterim(combined);
    };

    recognition.onend = () => {
      setIsListening(false);
      setVoiceInterim('');
      const spoken = voiceTranscriptRef.current.trim();
      voiceTranscriptRef.current = '';
      if (spoken) {
        setTextInput(spoken);
        setParsedData(parseSmartInputWithMode(spoken, selectedMode));
      }
    };

    recognition.onerror = (e) => {
      console.warn('Voice error:', e.error);
      setIsListening(false);
      setVoiceInterim('');
    };

    recognition.start();
  };

  const stopVoiceRecognition = () => recognitionRef.current?.stop();

  // Keywords for detecting expense vs income
  const incomeKeywords = ['salary', 'earned', 'received', 'income', 'bonus', 'interest', 'dividend', 'payment', 'refund', 'returned', 'paid me', 'paid us', 'sales', 'revenue', 'sold', 'commission', 'tip', 'grant', 'profit'];
  const expenseKeywords = ['bought', 'lunch', 'dinner', 'breakfast', 'transport', 'taxi', 'shopping', 'fuel', 'bills', 'paid for', 'spent', 'expense', 'cost', 'subscription', 'fee'];

  // ─────────────────────────────────────────────────────────
  // BUSINESS ACCOUNTING CATEGORIES — Real business logic
  // ─────────────────────────────────────────────────────────
  const businessCategories = {
    sales: {
      name: 'Sales Income',
      // Any "sold" transaction is REVENUE — cash/receivable IN, income recognised
      keywords: [
        'sold', 'sale', 'sales', 'selling', 'delivered and paid', 'sold to',
        'made a sale', 'customer paid', 'client paid', 'received from customer',
        'received from client', 'invoice paid', 'payment received',
      ],
      emoji: '💵',
      accountingType: 'revenue',
      isIncome: true,
      taxNote: 'Taxable income — include in VAT return & income tax',
    },
    revenue: {
      name: 'Revenue / Service Income',
      keywords: [
        'revenue', 'earned', 'commission', 'service fee', 'consultation fee',
        'professional fee', 'rent received', 'interest received', 'royalty',
        'dividend received', 'received dividend',
      ],
      emoji: '📈',
      accountingType: 'revenue',
      isIncome: true,
      taxNote: 'Taxable income — declare in annual return',
    },
    cogs: {
      name: 'Stock & Inventory (COGS)',
      keywords: [
        'stock', 'inventory', 'goods', 'merchandise', 'produce', 'wholesale',
        'raw material', 'materials', 'supplies', 'resell', 'for sale', 'to sell',
        'products', 'items to sell', 'buy goods', 'bought goods', 'stock up',
        'maize', 'rice', 'beans', 'sugar', 'flour', 'oil', 'timber', 'cement',
        'clothes', 'shoes', 'electronics', 'phones', 'fabric', 'charcoal',
      ],
      emoji: '📦',
      accountingType: 'cogs',
      isIncome: false,
      taxNote: 'Deductible cost — reduces taxable profit',
    },
    capital_asset: {
      name: 'Capital Asset',
      keywords: [
        'investment', 'investments', 'invest in', 'capital', 'capex', 'asset', 'assets',
        'equipment', 'machinery', 'machine', 'vehicle', 'car', 'van', 'truck',
        'motorcycle', 'boda', 'computer', 'laptop', 'phone for business',
        'property', 'land', 'building', 'shop', 'office', 'warehouse',
        'solar', 'generator', 'fridge', 'freezer', 'refrigerator',
        'furniture', 'shelves', 'shelf', 'display', 'tools',
      ],
      emoji: '🏭',
      accountingType: 'asset',
      isIncome: false,
      taxNote: 'Depreciable asset — claim capital allowance',
    },
    tax_payment: {
      name: 'Tax Payment',
      // Tax paid to revenue authority = deductible business expense
      keywords: [
        'tax', 'income tax', 'corporate tax', 'business tax',
        'ura', 'kra', 'firs', 'sars', 'revenue authority',
        'withholding tax', 'wht', 'presumptive tax', 'local tax',
        'trading license', 'business permit fee',
      ],
      emoji: '🏛️',
      accountingType: 'tax_expense',
      isIncome: false,
      taxNote: 'Tax payment — record for annual tax reconciliation',
    },
    vat_collected: {
      name: 'VAT / Tax Collected on Sales',
      // VAT collected from customers is NOT income — it is a liability owed to govt
      keywords: [
        'vat collected', 'vat on sales', 'sales tax collected', 'collected vat',
        'output vat', 'gst collected', 'levied tax',
      ],
      emoji: '🧾',
      accountingType: 'tax_liability',
      isIncome: false,
      taxNote: 'VAT collected = liability — must be remitted to revenue authority',
    },
    paye: {
      name: 'PAYE / Payroll Tax',
      // Tax deducted from employee salaries — employer must remit to govt
      keywords: [
        'paye', 'payroll tax', 'employee tax', 'staff tax', 'nssf', 'nhif',
        'pension contribution', 'social security', 'deducted tax', 'tax withheld',
      ],
      emoji: '👷',
      accountingType: 'paye_liability',
      isIncome: false,
      taxNote: 'PAYE — deduct from salary, remit to revenue authority monthly',
    },
    operating_expense: {
      name: 'Operating Expense',
      keywords: [
        'rent', 'salary', 'wage', 'staff', 'worker', 'employee', 'payroll',
        'electricity', 'water', 'internet', 'airtime', 'data', 'utilities',
        'fuel', 'transport', 'delivery', 'marketing', 'advertising', 'signage',
        'printing', 'stationery', 'repairs', 'maintenance', 'cleaning',
        'insurance', 'security', 'guard', 'license', 'permit',
        'accountant', 'lawyer',
      ],
      emoji: '💸',
      accountingType: 'expense',
      isIncome: false,
      taxNote: 'Deductible expense — reduces taxable profit',
    },
    loan: {
      name: 'Loan / Liability',
      keywords: [
        'loan', 'borrowed', 'borrow', 'credit', 'financing', 'mortgage',
        'debt', 'overdraft', 'advance', 'lent me', 'microfinance', 'sacco',
      ],
      emoji: '🏦',
      accountingType: 'liability',
      isIncome: true,
      taxNote: 'Loan — not income, must be repaid. Interest is deductible',
    },
    loan_repayment: {
      name: 'Loan Repayment',
      keywords: ['repay', 'repayment', 'paid loan', 'loan payment', 'installment', 'instalment'],
      emoji: '🔄',
      accountingType: 'liability_payment',
      isIncome: false,
      taxNote: 'Principal repayment — not deductible. Interest portion is deductible',
    },
    owner_equity: {
      name: 'Owner Investment / Equity',
      keywords: ['invested my own', 'own capital', 'personal investment', 'owner contribution', 'capital injection', 'startup capital'],
      emoji: '💼',
      accountingType: 'equity',
      isIncome: true,
      taxNote: 'Capital contribution — not taxable income',
    },
    dividend_income: {
      name: 'Dividend Income',
      keywords: ['dividend received', 'received dividend', 'investment dividend', 'share dividend'],
      emoji: '💹',
      accountingType: 'dividend_income',
      isIncome: true,
      taxNote: 'Dividend received — report as non-operating income',
    },
    dividend_payout: {
      name: 'Dividend Payout',
      keywords: ['paid dividend', 'dividend payout', 'dividend paid to shareholder', 'shareholder dividend'],
      emoji: '🧮',
      accountingType: 'dividend_payout',
      isIncome: false,
      taxNote: 'Dividend payout — equity distribution, not operating expense',
    },
  };

  // ─────────────────────────────────────────────────────────
  // PERSONAL CATEGORIES — Real personal finance
  // ─────────────────────────────────────────────────────────
  const personalCategories = {
    income: {
      name: 'Income',
      keywords: ['salary', 'earned', 'received', 'bonus', 'commission', 'dividend', 'allowance', 'pay', 'wages'],
      emoji: '💰',
    },
    food: {
      name: 'Food & Dining',
      keywords: ['food', 'lunch', 'dinner', 'breakfast', 'restaurant', 'eating', 'groceries', 'supermarket', 'market'],
      emoji: '🍽️',
    },
    transport: {
      name: 'Transport',
      keywords: ['taxi', 'boda', 'uber', 'transport', 'bus', 'fuel', 'petrol', 'fare'],
      emoji: '🚗',
    },
    bills: {
      name: 'Bills & Utilities',
      keywords: ['rent', 'electricity', 'water', 'internet', 'tv', 'airtime', 'data', 'utility'],
      emoji: '🧾',
    },
    health: {
      name: 'Health',
      keywords: ['hospital', 'clinic', 'doctor', 'medicine', 'pharmacy', 'medical', 'health'],
      emoji: '🏥',
    },
    education: {
      name: 'Education',
      keywords: ['school', 'fees', 'tuition', 'university', 'college', 'books', 'training', 'course'],
      emoji: '📚',
    },
    personal_investment: {
      name: 'Personal Investment',
      keywords: ['saved', 'saving', 'invested', 'shares', 'land', 'property', 'deposit', 'fixed deposit', 'sacco', 'chama', 'merry-go-round'],
      emoji: '📊',
    },
    loan_personal: {
      name: 'Personal Loan',
      keywords: ['borrowed', 'loan', 'lent', 'credit', 'advance'],
      emoji: '🏦',
    },
    entertainment: {
      name: 'Entertainment',
      keywords: ['movie', 'cinema', 'concert', 'game', 'sport', 'gym', 'subscription', 'netflix', 'youtube'],
      emoji: '🎬',
    },
    family: {
      name: 'Family & Giving',
      keywords: ['tithe', 'offering', 'church', 'charity', 'donation', 'sent', 'family', 'parent', 'sibling', 'child', 'kids', 'school fees'],
      emoji: '❤️',
    },
  };

  const sanitizeProductName = (value) => {
    if (!value) return '';
    return value
      .replace(/\b(my|our|the|a|an)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  const extractBusinessProduct = (input, normalizedText) => {
    const soldPattern = /\bsold\s+(?:my\s+|our\s+|the\s+)?(.+?)(?:\s+to\s+.+?)?(?:\s+for\s+|\s+at\s+|\s+)?\d[\d,]*\.?\d*\s*(?:million|m\b|k\b|thousand)?/i;
    const boughtPattern = /\b(?:bought|purchased|buy|purchase)\s+(?:stock\s+of\s+)?(?:my\s+|our\s+|the\s+)?(.+?)(?:\s+from\s+.+?)?(?:\s+for\s+|\s+at\s+|\s+)?\d[\d,]*\.?\d*\s*(?:million|m\b|k\b|thousand)?/i;

    if (/\bsold\b/i.test(normalizedText)) {
      const soldMatch = input.match(soldPattern);
      if (soldMatch?.[1]) return sanitizeProductName(soldMatch[1]);
    }

    if (/\bbought\b|\bpurchased\b|\bbuy\b|\bpurchase\b/i.test(normalizedText)) {
      const boughtMatch = input.match(boughtPattern);
      if (boughtMatch?.[1]) return sanitizeProductName(boughtMatch[1]);
    }

    return '';
  };

  // Core parser — mode passed explicitly so it works from voice onend, mode switches, and typing
  const parseSmartInputWithMode = (input, mode) => {
    if (!input || !input.trim()) return null;

    const text = input.toLowerCase();

    // Extract amount — supports "500k", "1.5m", "500,000", plain numbers.
    // When TWO numbers appear ("soda 3 5k") the first is read as a quantity
    // and the second as the unit price, so the recorded amount is qty × price
    // rather than just the first digit typed.
    const numberTokenRegex = /(\d[\d,]*\.?\d*)\s*(million|thousand|m\b|k\b)?/gi;
    const numberTokens = [];
    let numMatch;
    while ((numMatch = numberTokenRegex.exec(text)) !== null) {
      if (!numMatch[0].trim()) { numberTokenRegex.lastIndex++; continue; }
      let value = parseFloat(numMatch[1].replace(/,/g, ''));
      const mult = (numMatch[2] || '').toLowerCase();
      if (mult === 'k' || mult === 'thousand') value *= 1000;
      else if (mult === 'm' || mult === 'million') value *= 1000000;
      numberTokens.push({ text: numMatch[0], raw: numMatch[1], hasMultiplier: !!mult, value });
    }

    // A "quantity" token is a small whole number with no k/m suffix and no
    // decimal/comma — e.g. the "3" in "soda 3 5k", not a price on its own.
    const looksLikeQuantity = (tok) => tok && !tok.hasMultiplier && !tok.raw.includes('.') && !tok.raw.includes(',') && tok.value >= 1 && tok.value <= 9999;

    let amount = 0;
    let quantity = null;
    let unitPrice = null;
    if (numberTokens.length >= 2 && looksLikeQuantity(numberTokens[0])) {
      quantity = numberTokens[0].value;
      unitPrice = numberTokens[1].value;
      amount = Math.round(quantity * unitPrice);
    } else if (numberTokens.length >= 1) {
      amount = numberTokens[0].value;
    }

    let isIncome = false;
    let detectedType = 'expense';
    let businessAccountingType = null;
    let detectedCategory = null;
    let categoryEmoji = '💸';
    let categoryName = '';

    if (mode === 'business') {
      // ─── BUSINESS RULES ─── priority order matters ───
      const hasBoughtVerb = /\bbought\b|\bpurchased\b|\bbuy\b|\bpurchase\b/i.test(text);
      const hasCapitalKeyword = businessCategories.capital_asset.keywords.some(kw => text.includes(kw));

      // RULE 0: PAYE / PAYROLL TAX — check before salary/wages
      if (businessCategories.paye.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'expense';
        businessAccountingType = 'paye_liability';
        detectedCategory = 'paye';
        categoryEmoji = '👷';
        categoryName = 'PAYE / Payroll Tax';
      }
      // RULE 1: VAT COLLECTED ON SALES — check before generic sales (it's not income!)
      else if (businessCategories.vat_collected.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'expense';
        businessAccountingType = 'tax_liability';
        detectedCategory = 'vat_collected';
        categoryEmoji = '🧾';
        categoryName = 'VAT Collected (Tax Liability)';
      }
      // RULE 2: TAX PAYMENT — paying tax to govt
      else if (businessCategories.tax_payment.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'expense';
        businessAccountingType = 'tax_expense';
        detectedCategory = 'tax_payment';
        categoryEmoji = '🏛️';
        categoryName = 'Tax Payment';
      }
      // RULE 2.1: DIVIDEND PAYOUT
      else if (businessCategories.dividend_payout.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'expense';
        businessAccountingType = 'dividend_payout';
        detectedCategory = 'dividend_payout';
        categoryEmoji = '🧮';
        categoryName = 'Dividend Payout';
      }
      // RULE 2.2: DIVIDEND INCOME
      else if (businessCategories.dividend_income.keywords.some(kw => text.includes(kw))) {
        isIncome = true;
        detectedType = 'income';
        businessAccountingType = 'dividend_income';
        detectedCategory = 'dividend_income';
        categoryEmoji = '💹';
        categoryName = 'Dividend Income';
      }
      // RULE 3: SOLD / SALES — HIGHEST priority revenue rule
      //  "sold X to Y for Z" → always INCOME / REVENUE
      else if (/\bsold\b|\bsale\b|\bsales\b|\bselling\b|\bmade a sale\b/i.test(text) ||
               businessCategories.sales.keywords.some(kw => text.includes(kw))) {
        isIncome = true;
        detectedType = 'income';
        businessAccountingType = 'revenue';
        detectedCategory = 'sales';
        categoryEmoji = '💵';
        categoryName = 'Sales Income';
      }
      // RULE 4: OTHER REVENUE / SERVICE INCOME
      else if (businessCategories.revenue.keywords.some(kw => text.includes(kw))) {
        isIncome = true;
        detectedType = 'income';
        businessAccountingType = 'revenue';
        detectedCategory = 'revenue';
        categoryEmoji = '📈';
        categoryName = 'Revenue / Service Income';
      }
      // RULE 5: LOAN RECEIVED — cash in but it's a liability
      else if (businessCategories.loan.keywords.some(kw => text.includes(kw)) &&
               !businessCategories.loan_repayment.keywords.some(kw => text.includes(kw))) {
        isIncome = true;
        detectedType = 'loan';
        businessAccountingType = 'liability';
        detectedCategory = 'loan';
        categoryEmoji = '🏦';
        categoryName = 'Loan Received (Liability)';
      }
      // RULE 6: LOAN REPAYMENT — paying back
      else if (businessCategories.loan_repayment.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'expense';
        businessAccountingType = 'liability_payment';
        detectedCategory = 'loan_repayment';
        categoryEmoji = '🔄';
        categoryName = 'Loan Repayment';
      }
      // RULE 6.5: ANY BOUGHT/PURCHASED IN BUSINESS MUST BE STOCK OR CAPITAL
      else if (hasBoughtVerb) {
        isIncome = false;
        detectedType = 'investment';
        if (hasCapitalKeyword) {
          businessAccountingType = 'asset';
          detectedCategory = 'capital_asset';
          categoryEmoji = '🏭';
          categoryName = 'Capital Asset';
        } else {
          businessAccountingType = 'cogs';
          detectedCategory = 'cogs';
          categoryEmoji = '📦';
          categoryName = 'Stock / Goods (COGS)';
        }
      }
      // RULE 7: CAPITAL ASSET — long-term fixed asset purchase
      else if (businessCategories.capital_asset.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'investment';
        businessAccountingType = 'asset';
        detectedCategory = 'capital_asset';
        categoryEmoji = '🏭';
        categoryName = 'Capital Asset';
      }
      // RULE 8: STOCK / GOODS / INVENTORY (COGS) — buying goods to sell
      else if (businessCategories.cogs.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'investment';
        businessAccountingType = 'cogs';
        detectedCategory = 'cogs';
        categoryEmoji = '📦';
        categoryName = 'Stock / Goods (COGS)';
      }
      // RULE 9: OWNER EQUITY — owner putting in own money
      else if (businessCategories.owner_equity.keywords.some(kw => text.includes(kw))) {
        isIncome = true;
        detectedType = 'income';
        businessAccountingType = 'equity';
        detectedCategory = 'owner_equity';
        categoryEmoji = '💼';
        categoryName = 'Owner Investment';
      }
      // RULE 10: OPERATING EXPENSE — day-to-day running costs
      else if (businessCategories.operating_expense.keywords.some(kw => text.includes(kw))) {
        isIncome = false;
        detectedType = 'expense';
        businessAccountingType = 'expense';
        detectedCategory = 'operating_expense';
        categoryEmoji = '💸';
        categoryName = 'Operating Expense';
      }
      // RULE 11: DEFAULT FALLBACK — use amount heuristics
      else {
        if (/\binvestment\b|\binvest\b|\bcapital\b|\bcapex\b|\basset\b/.test(text)) {
          detectedType = 'investment';
          businessAccountingType = 'asset';
          detectedCategory = 'capital_asset';
          categoryEmoji = '🏭';
          categoryName = 'Capital Asset';
        } else if (amount >= 2000000 && !/(spent|paid for|cost|bill|salary|rent)/i.test(text)) {
          detectedType = 'investment';
          businessAccountingType = 'asset';
          categoryEmoji = '🏭';
          categoryName = 'Possible Asset';
        } else if (/(bought|purchased)/i.test(text)) {
          detectedType = 'investment';
          businessAccountingType = 'cogs';
          categoryEmoji = '📦';
          categoryName = 'Goods Purchased';
        } else {
          detectedType = 'expense';
          businessAccountingType = 'expense';
          categoryEmoji = '💸';
          categoryName = 'Operating Expense';
        }
      }
    } else {
      // ─── PERSONAL RULES ───
      const hasIncome = incomeKeywords.some(kw => text.includes(kw));
      const hasExpense = expenseKeywords.some(kw => text.includes(kw));

      // Detect personal category
      for (const [key, cat] of Object.entries(personalCategories)) {
        if (cat.keywords.some(kw => text.includes(kw))) {
          detectedCategory = key;
          categoryEmoji = cat.emoji;
          categoryName = cat.name;
          break;
        }
      }

      if (hasIncome && !hasExpense) { isIncome = true; detectedType = 'income'; }
      else if (/borrowed|loan/i.test(text)) { isIncome = true; detectedType = 'loan'; }
      else if (/saved|saving|invested|deposit/i.test(text)) { isIncome = false; detectedType = 'saving'; }
      else { isIncome = false; detectedType = 'expense'; }
    }

    // Extract source/destination/action — including "sold to [customer]"
    let source = '';
    let action = '';

    const soldMatch = text.match(/\bsold\s+(?:to\s+)?([a-z][a-z\s]{1,20}?)(?:\s+\d|\s+for\s+|\s*$)/i);
    const boughtFromMatch = text.match(/bought\s+(?:from\s+)([a-z][a-z\s]{1,20}?)(?:\s+\d|\s*$)/i);
    const fromMatch = text.match(/from\s+([a-z][a-z\s]{1,20}?)(?:\s+\d|\s*$)/i);
    const atMatch = text.match(/at\s+([a-z][a-z\s]{1,20}?)(?:\s+\d|\s*$)/i);
    const toMatch = text.match(/to\s+([a-z][a-z\s]{1,20}?)(?:\s+\d|\s*$)/i);

    if (/\bsold\b/i.test(text)) {
      action = 'sold';
      if (soldMatch) source = soldMatch[1].trim();
      else if (toMatch) source = toMatch[1].trim();
    } else if (/\bbought\b/i.test(text)) {
      action = 'bought';
      if (boughtFromMatch) source = boughtFromMatch[1].trim();
      else if (fromMatch) source = fromMatch[1].trim();
    } else if (fromMatch) {
      action = 'from';
      source = fromMatch[1].trim();
    } else if (atMatch) {
      action = 'at';
      source = atMatch[1].trim();
    }

    const productName = mode === 'business' ? extractBusinessProduct(input, text) : '';
    let reportingBucket = 'general';
    if (mode === 'business') {
      if (detectedCategory === 'sales' || detectedCategory === 'revenue') reportingBucket = 'sold_income';
      else if (detectedCategory === 'cogs') reportingBucket = 'bought_stock';
      else if (detectedCategory === 'tax_payment') reportingBucket = 'tax_expense';
      else if (detectedCategory === 'vat_collected') reportingBucket = 'tax_liability';
      else if (detectedCategory === 'paye') reportingBucket = 'paye_liability';
      else if (detectedCategory === 'operating_expense' && /salary|wage|payroll|staff|employee/i.test(text)) reportingBucket = 'salary_expense';
      else if (detectedCategory === 'operating_expense') reportingBucket = 'operating_expense';
      else if (detectedCategory === 'capital_asset') reportingBucket = 'capital_asset';
      else if (detectedCategory === 'loan') reportingBucket = 'loan_inflow';
      else if (detectedCategory === 'loan_repayment') reportingBucket = 'loan_repayment';
      else if (detectedCategory === 'owner_equity') reportingBucket = 'owner_equity';
      else if (detectedCategory === 'dividend_income') reportingBucket = 'dividend_income';
      else if (detectedCategory === 'dividend_payout') reportingBucket = 'dividend_payout';
    }

    // Clean up description. When a quantity + product were both detected
    // ("Sold 3 Soda"), build it directly from those instead of running it
    // through the generic number/source stripping below — that logic reads
    // "sold <product>" as "sold to <customer>" and erases the product name.
    let description;
    if (quantity && productName && (action === 'sold' || action === 'bought')) {
      const verb = action === 'sold' ? 'Sold' : 'Bought';
      const titledProduct = productName.charAt(0).toUpperCase() + productName.slice(1);
      description = `${verb} ${quantity} ${titledProduct}`;
    } else {
      description = input.replace(/(\d[\d,]*\.?\d*)\s*(million|m\b|k\b|thousand)?/gi, '').trim();
      if (source) description = description.replace(new RegExp(`(?:from|at|bought|sold)\\s+${source}`, 'i'), '').trim();
      description = description.replace(/\s+/g, ' ').trim();
      description = description.charAt(0).toUpperCase() + description.slice(1);
    }
    if (!description || description.length < 2) {
      if (detectedType === 'income' && detectedCategory === 'sales') description = source ? `Sale to ${source}` : 'Sales Revenue';
      else if (detectedType === 'income') description = 'Income received';
      else if (detectedType === 'investment') description = categoryName || 'Business Investment';
      else if (detectedType === 'loan') description = 'Loan received';
      else if (businessAccountingType === 'tax_expense') description = 'Tax Payment';
      else if (businessAccountingType === 'paye_liability') description = 'PAYE / Payroll Tax';
      else description = categoryName || 'Expense';
    }

    return {
      amount: Math.round(amount),
      quantity,
      unitPrice: unitPrice !== null ? Math.round(unitPrice) : null,
      description,
      type: detectedType,
      isIncome,
      source,
      action,
      businessAccountingType,
      detectedCategory,
      categoryEmoji,
      categoryName,
      accountingType: mode,
      reportingBucket,
      productName,
      productAction: action === 'sold' || action === 'bought' ? action : null,
      ledgerSide: isIncome ? 'cash_in' : 'cash_out',
      originalText: input.trim(),
      isValid: amount > 0,
    };
  };

  // Convenience wrapper uses current selectedMode
  const parseSmartInput = (input) => parseSmartInputWithMode(input, selectedMode);

  // Handle smart input change
  const handleSmartInput = (e) => {
    const value = e.target.value;
    setTextInput(value);
    setParsedData(parseSmartInputWithMode(value, selectedMode));
  };

  // Re-parse when mode switches so the classification card updates immediately
  const handleModeChange = (mode) => {
    setSelectedMode(mode);
    if (textInput.trim()) setParsedData(parseSmartInputWithMode(textInput, mode));
  };

  // Focus input when modal opens; pre-fill voice transcript if provided
  useEffect(() => {
    if (isOpen) {
      setShowModeSelector(!transactionType);
      setSelectedMode(transactionType || 'personal');
      // Pre-fill text from voice recognition
      if (prefillText && prefillText.trim()) {
        setTextInput(prefillText.trim());
        const parsed = parseSmartInput(prefillText.trim());
        setParsedData(parsed);
      }
      if (inputRef.current) {
        setTimeout(() => inputRef.current?.focus(), 150);
      }
    } else {
      // Reset when modal closes
      setShowModeSelector(!transactionType);
      setSelectedMode(transactionType || 'personal');
      setTextInput('');
      setParsedData(null);
      setAiAnalysis(null);
      setIsListening(false);
      setVoiceInterim('');
      recognitionRef.current?.stop();
      voiceTranscriptRef.current = '';
      setQuickMode('free');
      setSelectedBusinessProfileId('');
      setTransactionDate(todayStr());
    }
    // Update selectedMode if transactionType prop changes
    if (transactionType && transactionType !== selectedMode) {
      setSelectedMode(transactionType);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, transactionType, prefillText]);

  // Load the user's business profiles when Business mode is active, so this
  // entry can be tagged with a business_profile_id — without this tag, the
  // transaction never shows up in PitchIn's live share valuation.
  useEffect(() => {
    if (!isOpen || selectedMode !== 'business') return;
    let cancelled = false;

    (async () => {
      setLoadingProfiles(true);
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || cancelled) return;
        const profiles = await getAllAccessibleBusinessProfiles(user.id, user.email);
        if (cancelled) return;
        setBusinessProfiles(profiles || []);
        // Respect a business already chosen upstream (the Record Transaction modal);
        // otherwise auto-select when there's exactly one business — no decision needed
        setSelectedBusinessProfileId(prev => prev || preselectedBusinessProfileId || (profiles?.length === 1 ? profiles[0].id : ''));
      } catch (err) {
        console.error('Failed to load business profiles for transaction tagging:', err);
      } finally {
        if (!cancelled) setLoadingProfiles(false);
      }
    })();

    return () => { cancelled = true; };
  }, [isOpen, selectedMode]);

  // Pre-fill the text input with "Sold " or "Bought " so the user just continues typing
  const handleQuickTab = (mode) => {
    setQuickMode(mode);
    const prefix = (mode === 'sold' || mode === 'qr') ? 'Sold ' : mode === 'bought' ? 'Bought ' : '';
    setTextInput(prefix);
    setParsedData(prefix.trim() ? parseSmartInputWithMode(prefix, selectedMode) : null);
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  // Owner has multiple businesses and hasn't picked which one this entry
  // belongs to — or the business-profile lookup is still in flight — block
  // submit rather than silently saving the entry untagged (business_profile_id
  // would end up null and it would never reach PitchIn's valuation).
  const needsBusinessSelection = selectedMode === 'business' &&
    (loadingProfiles || (businessProfiles.length > 1 && !selectedBusinessProfileId));

  // Submit transaction with AI analysis
  const handleSubmit = async () => {
    // The QR Pay tab bills by QR instead of recording now (see QrPaymentPanel).
    if (quickMode === 'qr') return;
    if (needsBusinessSelection) return;
    if (parsedData?.isValid) {
      setIsAnalyzing(true);
      
      try {
        // Get AI analysis if in business mode
        // Compose the timestamp from the picked date + current time-of-day, so a
        // backdated entry lands on the chosen day but still records a real time.
        const [dy, dm, dd] = transactionDate.split('-').map(Number);
        const now = new Date();
        const composedDate = new Date(dy, (dm || 1) - 1, dd || 1, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
        let finalTransaction = {
          type: 'smart_entry',
          amount: parsedData.amount,
          quantity: parsedData.quantity,
          unitPrice: parsedData.unitPrice,
          description: parsedData.description,
          entryType: parsedData.type,
          isIncome: parsedData.isIncome,
          source: parsedData.source,
          action: parsedData.action,
          timestamp: composedDate.toISOString(),
          rawInput: textInput,
          accountingType: parsedData.accountingType,
          category: parsedData.detectedCategory,
          categoryName: parsedData.categoryName,
          categoryEmoji: parsedData.categoryEmoji,
          businessAccountingType: parsedData.businessAccountingType,
          reportingBucket: parsedData.reportingBucket,
          productName: parsedData.productName || null,
          productAction: parsedData.productAction,
          ledgerSide: parsedData.ledgerSide,
          originalText: parsedData.originalText,
          aiConfidence: 0.95,
          auditTrail: `Categorized as ${parsedData.categoryName || 'General'} (${parsedData.businessAccountingType || 'expense'})`,
          // Tags this entry to a specific business so it feeds PitchIn's live
          // share valuation — omitted entirely for personal-mode entries.
          businessProfileId: selectedMode === 'business' ? (selectedBusinessProfileId || null) : null
        };

        if (receiptRef.trim()) finalTransaction.receiptRef = receiptRef.trim();
        if (receiptFile) {
          if (!navigator.onLine) {
            setReceiptError('You are offline — remove the receipt photo to save now, or reconnect to attach it.');
            return;
          }
          const file = await compressReceiptImage(receiptFile);
          const { data: { session } } = await supabase.auth.getSession();
          const upload = await uploadToR2({ file, folder: RECEIPT_FOLDER, accessToken: session?.access_token });
          if (!upload.success) {
            setReceiptError(upload.error || 'Receipt upload failed. Try again or remove the photo.');
            return;
          }
          finalTransaction.receiptUrl = upload.url;
          finalTransaction.receiptAttachedAt = new Date().toISOString();
        }

        // Use OpenAI for professional accounting analysis in business mode
        if (selectedMode === 'business') {
          const enrichedTransaction = await analyzeTransactionWithAI(finalTransaction);
          finalTransaction = enrichedTransaction;
        }

        if (onSubmit) {
          onSubmit(finalTransaction);
        }

        // Reset
        setTextInput('');
        setParsedData(null);
        setAiAnalysis(null);
        clearReceipt();
        setReceiptRef('');
        if (onClose) onClose();
      } catch (error) {
        console.error('❌ Submit failed:', error);
      } finally {
        setIsAnalyzing(false);
      }
    }
  };

  // Handle Enter key
  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && parsedData?.isValid && !needsBusinessSelection) {
      handleSubmit();
    }
  };

  if (!isOpen) return null;

  // Mode Selection Modal
  if (showModeSelector) {
    return (
      <div className={fullPage ? 'fixed inset-0 z-[80] overflow-y-auto bg-slate-50' : 'fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4'}>
        {fullPage && (
          <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
            <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
              <button type="button" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600" aria-label="Back to dashboard">
                <X className="h-4 w-4" />
              </button>
              <h1 className="text-base font-bold text-slate-900">Record a transaction</h1>
            </div>
          </header>
        )}
        <div className={fullPage ? 'mx-auto w-full max-w-2xl space-y-6 px-4 py-6' : 'bg-white rounded-2xl shadow-2xl p-6 max-w-sm w-full space-y-6 animate-in'}>
          {/* Header */}
          <div className="text-center space-y-2">
            <h2 className="text-2xl font-bold text-gray-900">Select Account Type</h2>
            <p className="text-gray-600">Choose how you want to record this transaction</p>
          </div>

          {/* Option Cards */}
          <div className="space-y-3">
            {/* Personal Account */}
            <button
              onClick={() => {
                setSelectedMode('personal');
                setShowModeSelector(false);
              }}
              className="w-full p-4 border-2 border-purple-300 rounded-xl hover:bg-purple-50 hover:border-purple-500 transition group"
            >
              <div className="flex items-center gap-3">
                <div className="text-4xl">👤</div>
                <div className="text-left">
                  <div className="font-bold text-gray-900 group-hover:text-purple-700">Personal Account</div>
                  <div className="text-sm text-gray-600">Track personal expenses & income</div>
                </div>
              </div>
            </button>

            {/* Business Account */}
            <button
              onClick={() => {
                setSelectedMode('business');
                setShowModeSelector(false);
              }}
              className="w-full p-4 border-2 border-blue-300 rounded-xl hover:bg-blue-50 hover:border-blue-500 transition group"
            >
              <div className="flex items-center gap-3">
                <div className="text-4xl">🏢</div>
                <div className="text-left">
                  <div className="font-bold text-gray-900 group-hover:text-blue-700">Business Account</div>
                  <div className="text-sm text-gray-600">Professional accounting with assets</div>
                </div>
              </div>
            </button>
          </div>

          {/* Close button */}
          <button
            onClick={() => {
              setShowModeSelector(false);
              if (onClose) onClose();
            }}
            className="w-full py-3 text-gray-600 hover:text-gray-900 font-medium"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={fullPage ? 'fixed inset-0 z-[80] overflow-y-auto bg-slate-50' : 'fixed inset-0 bg-black/40 z-50 flex flex-col justify-between'}>
      {fullPage ? (
        <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
          <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
            <button type="button" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600" aria-label="Back to dashboard">
              <X className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-bold text-slate-900">Record a transaction</h1>
              <p className="text-xs text-slate-500">Type, speak, add a receipt, or create a QR bill</p>
            </div>
          </div>
        </header>
      ) : (
        <div className="flex-1 cursor-pointer" onClick={onClose} />
      )}

      <div className={fullPage ? 'mx-auto w-full max-w-2xl bg-white' : `${selectedMode === 'business' ? 'bg-gradient-to-r from-slate-50 to-blue-50' : 'bg-white'} border-t-2 ${selectedMode === 'business' ? 'border-blue-400' : 'border-purple-400'} shadow-2xl`}>
        <div className={fullPage ? 'space-y-4 p-4' : 'p-3 pb-safe space-y-3'} style={{ paddingBottom: fullPage ? 'max(16px, env(safe-area-inset-bottom))' : 'max(12px, env(safe-area-inset-bottom))' }}>
          {/* Mode Selector */}
          {!transactionType && (
            <div className="flex gap-2">
              <button
                onClick={() => handleModeChange('business')}
                className={`flex-1 px-4 py-3 rounded-lg font-semibold transition flex items-center justify-center gap-3 ${
                  selectedMode === 'business'
                    ? 'bg-blue-600 text-white border-2 border-blue-700'
                    : 'bg-gray-100 text-gray-700 border-2 border-gray-300 hover:border-blue-400'
                }`}
              >
                <span className="text-2xl">🏢</span>
                <span>Business</span>
              </button>
              <button
                onClick={() => handleModeChange('personal')}
                className={`flex-1 px-4 py-3 rounded-lg font-semibold transition flex items-center justify-center gap-3 ${
                  selectedMode === 'personal'
                    ? 'bg-purple-600 text-white border-2 border-purple-700'
                    : 'bg-gray-100 text-gray-700 border-2 border-gray-300 hover:border-purple-400'
                }`}
              >
                <span className="text-2xl">👤</span>
                <span>Personal</span>
              </button>
            </div>
          )}

          {/* Transaction Type Indicator */}
          {transactionType && (
            <div className={`px-3 py-2 rounded-lg flex items-center gap-2 text-sm font-semibold ${
              selectedMode === 'business' 
                ? 'bg-blue-600/20 text-blue-700 border border-blue-300' 
                : 'bg-green-600/20 text-green-700 border border-green-300'
            }`}>
              {selectedMode === 'business' ? (
                <>
                  <Briefcase className="w-4 h-4" />
                  <span>Business Account - Professional Accounting Mode</span>
                </>
              ) : (
                <>
                  <DollarSign className="w-4 h-4" />
                  <span>Personal Account</span>
                </>
              )}
            </div>
          )}

          {/* Current Mode Display (web only) */}
          {!transactionType && (
            <div className={`px-3 py-2 rounded-lg flex items-center gap-2 text-sm font-semibold ${
              selectedMode === 'business' 
                ? 'bg-blue-600/20 text-blue-700 border border-blue-300' 
                : 'bg-green-600/20 text-green-700 border border-green-300'
            }`}>
              {selectedMode === 'business' ? (
                <>
                  <Briefcase className="w-4 h-4" />
                  <span>Professional Accounting Mode</span>
                </>
              ) : (
                <>
                  <DollarSign className="w-4 h-4" />
                  <span>Personal Finance Mode</span>
                </>
              )}
            </div>
          )}

          {/* Business Profile Tag — required for this entry to count toward
              PitchIn's live share valuation for that business */}
          {selectedMode === 'business' && (
            loadingProfiles ? (
              <div className="flex items-center gap-2 text-xs text-gray-500 px-1">
                <Loader className="w-3.5 h-3.5 animate-spin" />
                Loading your businesses…
              </div>
            ) : businessProfiles.length === 0 ? (
              <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-800">
                No business profile found — this entry won't count toward any business's share valuation. Create a business in PitchIn first.
              </div>
            ) : businessProfiles.length === 1 ? (
              <div className="px-3 py-2 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-800 flex items-center gap-1.5">
                <Briefcase className="w-3.5 h-3.5 shrink-0" />
                Tagged to <span className="font-semibold">{businessProfiles[0].business_name}</span>
              </div>
            ) : (
              <select
                value={selectedBusinessProfileId}
                onChange={e => setSelectedBusinessProfileId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg border-2 border-blue-300 bg-white text-sm font-medium text-gray-800 focus:outline-none focus:border-blue-500"
              >
                <option value="" className="bg-white text-gray-900">Select which business this belongs to…</option>
                {businessProfiles.map(p => (
                  <option key={p.id} value={p.id} className="bg-white text-gray-900">{p.business_name}</option>
                ))}
              </select>
            )
          )}

          {/* Transaction date — defaults to today, editable to backdate an entry (a QR bill is always dated when it is paid) */}
          {quickMode !== 'qr' && <div className="flex items-center gap-2">
            <div className={`flex-1 flex items-center gap-2 border-2 rounded-lg px-3 py-2 ${
              selectedMode === 'business' ? 'border-blue-200 bg-white' : 'border-gray-200 bg-white'
            }`}>
              <Calendar className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <input
                type="date"
                value={transactionDate}
                max={todayStr()}
                onChange={(e) => setTransactionDate(e.target.value || todayStr())}
                className="flex-1 min-w-0 text-sm text-gray-800 bg-transparent focus:outline-none"
              />
            </div>
            {transactionDate !== todayStr() && (
              <span className="flex-shrink-0 text-[10px] font-bold text-amber-700 bg-amber-100 border border-amber-300 rounded-full px-2 py-1">
                Backdated
              </span>
            )}
          </div>}

          {/* Optional receipt photo — proof that backs this entry in reports */}
          <div>
            <input ref={receiptInputRef} type="file" accept="image/*" className="hidden" onChange={handleReceiptPicked} />
            {quickMode === 'qr' ? null : receiptFile ? (
              <div className="flex items-center gap-2 border-2 border-emerald-200 bg-emerald-50 rounded-lg px-3 py-2">
                {receiptPreview && <img src={receiptPreview} alt="Receipt preview" className="w-9 h-9 rounded object-cover flex-shrink-0" />}
                <span className="flex-1 min-w-0 text-xs font-semibold text-emerald-800 truncate">🧾 Receipt attached · {receiptFile.name || 'photo'}</span>
                <button type="button" onClick={clearReceipt} className="p-1 text-emerald-700 hover:text-emerald-900" aria-label="Remove receipt photo">
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => receiptInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 border-2 border-dashed border-gray-300 bg-white rounded-lg px-3 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-50"
              >
                <Paperclip className="w-4 h-4" /> Attach receipt photo (optional)
              </button>
            )}
            <input
              type="text"
              value={receiptRef}
              onChange={(e) => setReceiptRef(e.target.value.slice(0, 60))}
              placeholder="Receipt / reference no. (optional)"
              className="mt-2 w-full border-2 border-gray-200 bg-white rounded-lg px-3 py-2 text-sm text-gray-800 focus:outline-none focus:border-blue-300"
            />
            {receiptError && <p className="mt-1 text-xs text-red-600">{receiptError}</p>}
          </div>

          {/* Quick Entry Tabs — pre-fill "Sold " or "Bought " into the input */}
          <div className="flex gap-1.5">
            {[
              { id: 'free',   label: '✍️ Free',   on: 'bg-gray-700 text-white',   off: 'bg-white border border-gray-300 text-gray-600 hover:bg-gray-50' },
              { id: 'sold',   label: '💵 Sold',   on: 'bg-green-500 text-white',  off: 'bg-white border border-green-200 text-green-700 hover:bg-green-50' },
              { id: 'bought', label: '📦 Bought', on: 'bg-amber-500 text-white',  off: 'bg-white border border-amber-200 text-amber-700 hover:bg-amber-50' },
              { id: 'qr',     label: '🔳 QR Pay', on: 'bg-indigo-600 text-white', off: 'bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50' },
            ].map(tab => (
              <button key={tab.id} onClick={() => handleQuickTab(tab.id)}
                className={`flex-1 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap ${quickMode === tab.id ? tab.on : tab.off}`}>
                {tab.label}
              </button>
            ))}
          </div>

          {/* Input Field */}
          <div className="flex items-center gap-2 w-full">
            {/* Text input with mic inside */}
            <div className={`flex-1 min-w-0 flex items-center border-2 rounded-xl px-3 transition-all ${
              isListening
                ? 'border-red-400 bg-red-50'
                : selectedMode === 'business'
                  ? 'border-blue-300 bg-white focus-within:ring-2 focus-within:ring-blue-400'
                  : 'border-gray-300 bg-white focus-within:ring-2 focus-within:ring-purple-400'
            }`}>
              <input
                ref={inputRef}
                type="text"
                placeholder={
                  isListening
                    ? '🎙 Listening...'
                    : selectedMode === 'business'
                      ? '"Sold soda 3 5k" • "Bought stock 500k" • "Paid tax 200k"'
                      : '"Lunch 15k" • "Salary 800k" • "Bought shoes 120k"'
                }
                value={isListening ? voiceInterim : textInput}
                onChange={(e) => { if (!isListening) handleSmartInput(e); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !isListening) handleKeyPress(e); }}
                readOnly={isListening}
                autoComplete="off"
                className="flex-1 min-w-0 py-3 text-base text-gray-900 bg-transparent focus:outline-none"
              />
              {/* Mic button — inside the input box, right side */}
              {voiceSupported && (
                <button
                  type="button"
                  onClick={() => isListening ? stopVoiceRecognition() : startVoiceRecognition()}
                  title={isListening ? 'Stop' : 'Speak'}
                  className={`flex-shrink-0 ml-1 p-2 rounded-lg transition active:scale-90 ${
                    isListening
                      ? 'text-red-500 animate-pulse'
                      : 'text-gray-400 hover:text-gray-600'
                  }`}
                >
                  {isListening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                </button>
              )}
            </div>

            {/* Send button — always fully visible (the QR Pay tab has its own "Generate payment QR" button below) */}
            {quickMode !== 'qr' && <button
              onClick={handleSubmit}
              disabled={!parsedData?.isValid || isAnalyzing || isListening || needsBusinessSelection}
              className={`flex-shrink-0 w-12 h-12 rounded-xl font-bold transition flex items-center justify-center ${
                parsedData?.isValid && !isAnalyzing && !isListening && !needsBusinessSelection
                  ? 'bg-gradient-to-br from-blue-500 to-cyan-500 text-white shadow-md active:scale-95'
                  : 'bg-gray-200 text-gray-400 cursor-not-allowed'
              }`}
            >
              {isAnalyzing
                ? <Loader className="w-5 h-5 animate-spin" />
                : <Send className="w-5 h-5" />}
            </button>}
          </div>

          {/* QR Pay: bill by QR now, the sale reaches transactions and reports when it is paid */}
          {quickMode === 'qr' && (
            <QrPaymentPanel
              parsed={parsedData}
              rawInput={textInput}
              mode={selectedMode}
              businessProfileId={selectedBusinessProfileId || (businessProfiles.length === 1 ? businessProfiles[0].id : '')}
              businessName={selectedMode === 'business'
                ? (businessProfiles.find((p) => p.id === (selectedBusinessProfileId || (businessProfiles.length === 1 ? businessProfiles[0].id : '')))?.business_name || '')
                : ''}
              receiptRef={receiptRef.trim()}
              blocked={needsBusinessSelection}
              onPaid={(request) => { if (onQrPaid) onQrPaid(request); }}
            />
          )}

          {/* Smart Detection Display - Enhanced for Business */}
          {parsedData && (() => {
            // Derive display properties from new category fields
            const acctType = parsedData.businessAccountingType;
            const isCOGS    = acctType === 'cogs';
            const isAsset   = acctType === 'asset';
            const isLiab    = acctType === 'liability' || acctType === 'liability_payment';
            const isEquity  = acctType === 'equity';
            const isRevenue = acctType === 'revenue';
            const isExpense = acctType === 'expense';

            const cardBg =
              !parsedData.isValid     ? 'bg-gray-50 border-gray-300' :
              isCOGS || isAsset      ? 'bg-amber-50 border-amber-300' :
              isRevenue || isEquity  ? 'bg-green-50 border-green-300' :
              isLiab                 ? 'bg-blue-50 border-blue-300' :
              isExpense              ? 'bg-orange-50 border-orange-300' :
              parsedData.isIncome    ? 'bg-green-50 border-green-300' :
                                       'bg-orange-50 border-orange-300';

            const amountColor =
              isCOGS || isAsset     ? 'text-amber-600' :
              isRevenue || isEquity ? 'text-green-600' :
              isLiab                ? 'text-blue-600' :
                                      'text-orange-600';

            const icon = parsedData.categoryEmoji ||
              (parsedData.type === 'investment' ? '💰' : parsedData.isIncome ? '📈' : '💸');

            const amountDisplay = parsedData.isIncome
              ? `+${parsedData.amount.toLocaleString()}`
              : (isCOGS || isAsset)
                ? `${parsedData.amount.toLocaleString()}`   // no +/- for assets
                : `-${parsedData.amount.toLocaleString()}`;

            // Badge label for business mode
            const badgeLabel = parsedData.categoryName ||
              (parsedData.type === 'investment' ? 'Business Investment' :
               parsedData.type === 'income'     ? 'Income / Revenue' : 'Expense');

            // Accounting label (shown under the amount)
            const acctLabel =
              acctType === 'revenue'          ? 'DR Cash / Receivable · CR Sales Revenue' :
              acctType === 'cogs'             ? 'DR Inventory/COGS · CR Cash — deductible' :
              acctType === 'asset'            ? 'DR Fixed Asset · CR Cash — claim capital allowance' :
              acctType === 'liability'        ? 'DR Cash · CR Loan Payable — not taxable' :
              acctType === 'liability_payment'? 'DR Loan Payable · CR Cash — principal not deductible' :
              acctType === 'equity'           ? 'DR Cash · CR Owner Equity — not taxable income' :
              acctType === 'expense'          ? 'DR Operating Expense · CR Cash — deductible' :
              acctType === 'tax_expense'      ? 'DR Tax Expense · CR Cash — declare in tax return' :
              acctType === 'tax_liability'    ? 'DR Cash · CR VAT Payable — remit to authority' :
              acctType === 'paye_liability'   ? 'DR Salary Expense · CR PAYE Payable — remit monthly' : null;

            return (
              <div className={`rounded-lg p-4 flex flex-col gap-3 transition border-2 ${cardBg}`}>
                {/* Main Transaction Info */}
                <div className="flex items-center gap-3">
                  <span className="text-3xl">{icon}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-bold text-gray-900 text-sm">{parsedData.description}</div>
                    {parsedData.source && (
                      <div className="text-xs text-gray-600 mt-1">
                        {parsedData.action === 'bought' && '� From:'}
                        {parsedData.action === 'sold'   && '🤝 Customer:'}
                        {parsedData.action === 'from'   && '📤 From:'}
                        {parsedData.action === 'at'     && '📍 At:'}
                        {!parsedData.action && '📌'} {parsedData.source}
                      </div>
                    )}
                    {parsedData.quantity && (
                      <div className="text-xs text-gray-600 mt-1">
                        🔢 {parsedData.quantity} × {parsedData.unitPrice.toLocaleString()} = {parsedData.amount.toLocaleString()}
                      </div>
                    )}
                    {selectedMode === 'business' && acctLabel && (
                      <div className="text-xs text-gray-500 mt-1 font-mono">📊 {acctLabel}</div>
                    )}
                  </div>
                  <div className={`text-xl font-bold text-right flex-shrink-0 ${amountColor}`}>
                    {amountDisplay}
                  </div>
                </div>

                {/* Accounting Category Badge (Business Only) */}
                {selectedMode === 'business' && parsedData.categoryName && (
                  <div className="bg-white/70 rounded-lg px-3 py-2 flex items-center gap-2 text-sm">
                    <span className="text-lg">{parsedData.categoryEmoji}</span>
                    <span className="font-semibold text-gray-800">{badgeLabel}</span>
                    {/* Tax note for business compliance */}
                    {businessCategories[parsedData.detectedCategory]?.taxNote && (
                      <span className="text-xs text-indigo-600 ml-1 hidden sm:inline">
                        📌 {businessCategories[parsedData.detectedCategory].taxNote}
                      </span>
                    )}
                    {acctType && (
                      <span className={`ml-auto text-xs font-bold px-2 py-0.5 rounded-full ${
                        isCOGS || isAsset     ? 'bg-amber-200 text-amber-800' :
                        isRevenue || isEquity ? 'bg-green-200 text-green-800' :
                        isLiab               ? 'bg-blue-200 text-blue-800' :
                                               'bg-gray-200 text-gray-700'
                      }`}>
                        {acctType.toUpperCase().replace('_', ' ')}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Analyzing spinner (business mode) */}
          {selectedMode === 'business' && isAnalyzing && (
            <div className="bg-blue-50 border border-blue-200 rounded px-3 py-2 flex items-center gap-2">
              <Loader className="w-4 h-4 animate-spin text-blue-600" />
              <span className="text-xs text-blue-700">🤖 Consulting professional accountant...</span>
            </div>
          )}

          {/* Helper Text */}
          {!textInput && !isListening && (
            <p className="text-xs text-gray-500 text-center">
              {selectedMode === 'business'
                ? '💵 "Sold soda 3 5k" (qty × price) • 📦 "Bought stock 2m" • 🏛️ "Paid tax 300k"'
                : '💡 "Lunch 15k" • "Salary 800k" • "Saved 100k" • "Transport 5k"'}
            </p>
          )}
          {isListening && (
            <p className="text-center text-xs text-red-500 animate-pulse font-medium">
              🎙 Listening... tap the mic to stop
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default SmartTransactionEntry;
