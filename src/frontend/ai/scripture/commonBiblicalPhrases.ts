import type { MatchResult } from "../../../types/ai/Ai"
import type { BibleCacheData } from "./BibleCacheManager"

interface BiblicalPhraseEntry {
    phrases: string[]
    books: string[]
    chapter: number
    verse: number
}

// Pre-warmed table of iconic quoted & paraphrased sermon verses for <1ms quote lookup.
const COMMON_BIBLICAL_PHRASES: BiblicalPhraseEntry[] = [
    { phrases: ["in the beginning god created", "god created the heavens and the earth"], books: ["Genesis"], chapter: 1, verse: 1 },
    { phrases: ["for god so loved the world", "god so loved the world that he gave"], books: ["John"], chapter: 3, verse: 16 },
    { phrases: ["in the beginning was the word", "and the word was with god"], books: ["John"], chapter: 1, verse: 1 },
    { phrases: ["the word became flesh and dwelt", "word was made flesh"], books: ["John"], chapter: 1, verse: 14 },
    { phrases: ["the thief comes only to steal", "the thief cometh not but for to steal"], books: ["John"], chapter: 10, verse: 10 },
    { phrases: ["i am the way the truth and the life", "no one comes to the father except through me"], books: ["John"], chapter: 14, verse: 6 },
    { phrases: ["the lord is my shepherd", "i shall not want"], books: ["Psalms", "Psalm"], chapter: 23, verse: 1 },
    { phrases: ["though i walk through the valley of the shadow", "yea though i walk through the valley"], books: ["Psalms", "Psalm"], chapter: 23, verse: 4 },
    { phrases: ["the earth is the lords and the fullness", "earth is the lord's and everything in it"], books: ["Psalms", "Psalm"], chapter: 24, verse: 1 },
    { phrases: ["create in me a clean heart", "renew a right spirit within me"], books: ["Psalms", "Psalm"], chapter: 51, verse: 10 },
    { phrases: ["be still and know that i am god"], books: ["Psalms", "Psalm"], chapter: 46, verse: 10 },
    { phrases: ["he that dwells in the secret place", "whoever dwells in the shelter of the most high"], books: ["Psalms", "Psalm"], chapter: 91, verse: 1 },
    { phrases: ["a thousand may fall at your side", "a thousand shall fall at thy side"], books: ["Psalms", "Psalm"], chapter: 91, verse: 7 },
    { phrases: ["thy word is a lamp unto my feet", "your word is a lamp for my feet"], books: ["Psalms", "Psalm"], chapter: 119, verse: 105 },
    { phrases: ["i will lift up my eyes to the hills", "i lift up mine eyes unto the hills"], books: ["Psalms", "Psalm"], chapter: 121, verse: 1 },
    { phrases: ["unless the lord builds the house", "except the lord build the house"], books: ["Psalms", "Psalm"], chapter: 127, verse: 1 },
    { phrases: ["trust in the lord with all your heart", "lean not on your own understanding"], books: ["Proverbs"], chapter: 3, verse: 5 },
    { phrases: ["a soft answer turns away wrath", "gentle answer turns away wrath"], books: ["Proverbs"], chapter: 15, verse: 1 },
    { phrases: ["death and life are in the power of the tongue", "power of life and death is in the tongue"], books: ["Proverbs"], chapter: 18, verse: 21 },
    { phrases: ["train up a child in the way he should go"], books: ["Proverbs"], chapter: 22, verse: 6 },
    { phrases: ["iron sharpens iron"], books: ["Proverbs"], chapter: 27, verse: 17 },
    { phrases: ["by his stripes we are healed", "with his stripes we are healed", "by his wounds we are healed"], books: ["Isaiah"], chapter: 53, verse: 5 },
    { phrases: ["no weapon formed against you shall prosper", "no weapon that is formed against thee", "no weapon fashioned against you"], books: ["Isaiah"], chapter: 54, verse: 17 },
    { phrases: ["they that wait upon the lord shall renew", "those who wait on the lord shall renew", "mount up with wings like eagles"], books: ["Isaiah"], chapter: 40, verse: 31 },
    { phrases: ["arise shine for your light has come"], books: ["Isaiah"], chapter: 60, verse: 1 },
    { phrases: ["for i know the plans i have for you", "thoughts that i think toward you saith the lord"], books: ["Jeremiah"], chapter: 29, verse: 11 },
    { phrases: ["call unto me and i will answer", "call to me and i will answer you"], books: ["Jeremiah"], chapter: 33, verse: 3 },
    { phrases: ["the joy of the lord is your strength", "joy of the lord is my strength"], books: ["Nehemiah"], chapter: 8, verse: 10 },
    { phrases: ["if my people who are called by my name", "if my people which are called by my name"], books: ["2 Chronicles", "II Chronicles"], chapter: 7, verse: 14 },
    { phrases: ["not by might nor by power but by my spirit"], books: ["Zechariah"], chapter: 4, verse: 6 },
    { phrases: ["seek first the kingdom of god", "seek ye first the kingdom"], books: ["Matthew"], chapter: 6, verse: 33 },
    { phrases: ["ask and it will be given to you", "ask and it shall be given you"], books: ["Matthew"], chapter: 7, verse: 7 },
    { phrases: ["come to me all you who are weary", "come unto me all ye that labor"], books: ["Matthew"], chapter: 11, verse: 28 },
    { phrases: ["where two or three are gathered together", "where two or three gather in my name"], books: ["Matthew"], chapter: 18, verse: 20 },
    { phrases: ["go therefore and make disciples of all nations", "go ye therefore and teach all nations"], books: ["Matthew"], chapter: 28, verse: 19 },
    { phrases: ["with god all things are possible"], books: ["Matthew"], chapter: 19, verse: 26 },
    { phrases: ["you shall receive power when the holy spirit", "ye shall receive power after that the holy ghost"], books: ["Acts"], chapter: 1, verse: 8 },
    { phrases: ["for all have sinned and fall short of the glory"], books: ["Romans"], chapter: 3, verse: 23 },
    { phrases: ["for the wages of sin is death"], books: ["Romans"], chapter: 6, verse: 23 },
    { phrases: ["there is therefore now no condemnation"], books: ["Romans"], chapter: 8, verse: 1 },
    { phrases: ["all things work together for good to those", "all things work together for good to them"], books: ["Romans"], chapter: 8, verse: 28 },
    { phrases: ["if god is for us who can be against us", "if god be for us who can be against us"], books: ["Romans"], chapter: 8, verse: 31 },
    { phrases: ["more than conquerors through him who loved us"], books: ["Romans"], chapter: 8, verse: 37 },
    { phrases: ["faith comes by hearing and hearing by the word"], books: ["Romans"], chapter: 10, verse: 17 },
    { phrases: ["do not be conformed to this world", "be not conformed to this world"], books: ["Romans"], chapter: 12, verse: 2 },
    { phrases: ["if anyone is in christ he is a new creation", "if any man be in christ he is a new creature"], books: ["2 Corinthians", "II Corinthians"], chapter: 5, verse: 17 },
    { phrases: ["my grace is sufficient for you", "my grace is sufficient for thee"], books: ["2 Corinthians", "II Corinthians"], chapter: 12, verse: 9 },
    { phrases: ["i have been crucified with christ", "i am crucified with christ"], books: ["Galatians"], chapter: 2, verse: 20 },
    { phrases: ["the fruit of the spirit is love joy peace"], books: ["Galatians"], chapter: 5, verse: 22 },
    { phrases: ["do not be deceived god is not mocked", "whatsoever a man soweth that shall he also reap"], books: ["Galatians"], chapter: 6, verse: 7 },
    { phrases: ["for by grace you have been saved through faith", "by grace are ye saved through faith"], books: ["Ephesians"], chapter: 2, verse: 8 },
    { phrases: ["now unto him who is able to do exceedingly", "exceeding abundantly above all that we ask"], books: ["Ephesians"], chapter: 3, verse: 20 },
    { phrases: ["put on the whole armor of god"], books: ["Ephesians"], chapter: 6, verse: 11 },
    { phrases: ["for we do not wrestle against flesh and blood", "we wrestle not against flesh and blood"], books: ["Ephesians"], chapter: 6, verse: 12 },
    { phrases: ["be anxious for nothing but in everything", "be careful for nothing but in every thing"], books: ["Philippians"], chapter: 4, verse: 6 },
    { phrases: ["and the peace of god which surpasses all understanding", "peace of god which passeth all understanding"], books: ["Philippians"], chapter: 4, verse: 7 },
    { phrases: ["i can do all things through christ who strengthens me", "i can do all things through christ which strengtheneth"], books: ["Philippians"], chapter: 4, verse: 13 },
    { phrases: ["cease not to pray for you", "all wisdom and spiritual understanding", "filled with the knowledge of his will"], books: ["Colossians"], chapter: 1, verse: 9 },
    { phrases: ["god has not given us a spirit of fear", "god hath not given us the spirit of fear"], books: ["2 Timothy", "II Timothy"], chapter: 1, verse: 7 },
    { phrases: ["all scripture is given by inspiration of god", "all scripture is god breathed"], books: ["2 Timothy", "II Timothy"], chapter: 3, verse: 16 },
    { phrases: ["the word of god is living and powerful", "word of god is quick and powerful and sharper"], books: ["Hebrews"], chapter: 4, verse: 12 },
    { phrases: ["let us therefore come boldly to the throne of grace", "come boldly unto the throne of grace"], books: ["Hebrews"], chapter: 4, verse: 16 },
    { phrases: ["now faith is the substance of things hoped for"], books: ["Hebrews"], chapter: 11, verse: 1 },
    { phrases: ["without faith it is impossible to please him", "without faith it is impossible to please god"], books: ["Hebrews"], chapter: 11, verse: 6 },
    { phrases: ["jesus christ is the same yesterday today and forever", "jesus christ the same yesterday and today and forever"], books: ["Hebrews"], chapter: 13, verse: 8 },
    { phrases: ["if any of you lacks wisdom let him ask", "if any of you lack wisdom let him ask of god"], books: ["James"], chapter: 1, verse: 5 },
    { phrases: ["resist the devil and he will flee from you"], books: ["James"], chapter: 4, verse: 7 },
    { phrases: ["cast all your anxiety on him", "casting all your care upon him for he careth"], books: ["1 Peter", "I Peter"], chapter: 5, verse: 7 },
    { phrases: ["be sober be vigilant because your adversary"], books: ["1 Peter", "I Peter"], chapter: 5, verse: 8 },
    { phrases: ["greater is he that is in you than he that is in the world"], books: ["1 John", "I John"], chapter: 4, verse: 4 },
    { phrases: ["wisdom is the principal thing", "therefore get wisdom and with all thy getting", "in all thy getting get understanding", "in all you are getting get understanding"], books: ["Proverbs"], chapter: 4, verse: 7 },
    { phrases: ["trust in the lord with all thine heart", "trust in the lord with all your heart"], books: ["Proverbs"], chapter: 3, verse: 5 },
    { phrases: ["death and life are in the power of the tongue", "the power of life and death is in the tongue"], books: ["Proverbs"], chapter: 18, verse: 21 },
    { phrases: ["this book of the law shall not depart out of thy mouth"], books: ["Joshua"], chapter: 1, verse: 8 },
    { phrases: ["thy word is a lamp unto my feet", "your word is a lamp for my feet"], books: ["Psalms", "Psalm"], chapter: 119, verse: 105 },
    { phrases: ["fear thou not for i am with thee", "do not fear for i am with you"], books: ["Isaiah"], chapter: 41, verse: 10 },
    { phrases: ["call unto me and i will answer thee"], books: ["Jeremiah"], chapter: 33, verse: 3 },
    { phrases: ["seek ye first the kingdom of god", "seek first his kingdom and his righteousness"], books: ["Matthew"], chapter: 6, verse: 33 },
    { phrases: ["be not conformed to this world but be ye transformed"], books: ["Romans"], chapter: 12, verse: 2 },
    { phrases: ["for we walk by faith not by sight", "we live by faith not by sight"], books: ["2 Corinthians", "II Corinthians"], chapter: 5, verse: 7 },
    { phrases: ["i can do all things through christ which strengtheneth me", "i can do all things through christ who strengthens me"], books: ["Philippians"], chapter: 4, verse: 13 },
    { phrases: ["filled with the knowledge of his will in all wisdom"], books: ["Colossians"], chapter: 1, verse: 9 },
    { phrases: ["in every thing give thanks", "in everything give thanks", "give thanks in all circumstances"], books: ["1 Thessalonians", "I Thessalonians"], chapter: 5, verse: 18 },
    { phrases: ["enter into his gates with thanksgiving", "into his courts with praise"], books: ["Psalms", "Psalm"], chapter: 100, verse: 4 },
    { phrases: ["it is a good thing to give thanks unto the lord", "good thing to give thanks to the lord", "sing praises unto thy name o most high"], books: ["Psalms", "Psalm"], chapter: 92, verse: 1 },
    { phrases: ["lovingkindness in the morning and thy faithfulness every night", "shew forth thy lovingkindness in the morning"], books: ["Psalms", "Psalm"], chapter: 92, verse: 2 },
    { phrases: ["horn of an unicorn", "horn of a unicorn", "anointed with fresh oil", "my horn shalt thou exalt"], books: ["Psalms", "Psalm"], chapter: 92, verse: 10 },
    { phrases: ["my eye shall see my desire on mine enemies", "see my desire upon mine enemies", "ears shall hear my desire of the wicked", "wicked that rise up against me"], books: ["Psalms", "Psalm"], chapter: 92, verse: 11 },
    { phrases: ["bless the lord o my soul and forget not all his benefits", "forget not all his benefits"], books: ["Psalms", "Psalm"], chapter: 103, verse: 2 },
    { phrases: ["i will bless the lord at all times", "his praise shall continually be in my mouth"], books: ["Psalms", "Psalm"], chapter: 34, verse: 1 },
    { phrases: ["whatsoever ye do in word or deed", "giving thanks to god and the father"], books: ["Colossians"], chapter: 3, verse: 17 },
    { phrases: ["out of them shall proceed thanksgiving", "out of them shall come thanksgiving"], books: ["Jeremiah"], chapter: 30, verse: 19 },
    { phrases: ["in every thing by prayer and supplication with thanksgiving", "by prayer and petition with thanksgiving"], books: ["Philippians"], chapter: 4, verse: 6 },
    { phrases: ["were there not ten cleansed", "were they not ten that were cleansed", "were there not ten cleansed but where are the nine"], books: ["Luke"], chapter: 17, verse: 17 },
    { phrases: ["returned to give glory to god", "not found that returned to give glory to god", "save this stranger"], books: ["Luke"], chapter: 17, verse: 18 },
    { phrases: ["thy faith hath made thee whole", "your faith has made you whole", "arise go thy way thy faith hath made thee whole"], books: ["Luke"], chapter: 17, verse: 19 },
    { phrases: ["god hath not given us the spirit of fear", "god has not given us a spirit of fear", "power and of love and of a sound mind"], books: ["2 Timothy", "II Timothy"], chapter: 1, verse: 7 },
    { phrases: ["now faith is the substance of things hoped for", "evidence of things not seen"], books: ["Hebrews"], chapter: 11, verse: 1 },
    { phrases: ["without faith it is impossible to please him", "without faith it is impossible to please god"], books: ["Hebrews"], chapter: 11, verse: 6 },
    { phrases: ["they overcame him by the blood of the lamb", "word of their testimony"], books: ["Revelation"], chapter: 12, verse: 11 },

    // Extended All-66-Book Sermon & Revival Corpus
    { phrases: ["while the earth remaineth seedtime and harvest", "seedtime and harvest and cold and heat"], books: ["Genesis"], chapter: 8, verse: 22 },
    { phrases: ["i will bless thee and make thy name great", "thou shalt be a blessing"], books: ["Genesis"], chapter: 12, verse: 2 },
    { phrases: ["is anything too hard for the lord"], books: ["Genesis"], chapter: 18, verse: 14 },
    { phrases: ["the lord shall fight for you and ye shall hold your peace", "the lord will fight for you you need only to be still"], books: ["Exodus"], chapter: 14, verse: 14 },
    { phrases: ["i am the lord that healeth thee", "the lord who heals you"], books: ["Exodus"], chapter: 15, verse: 26 },
    { phrases: ["ye shall serve the lord your god and he shall bless thy bread", "i will take sickness away from the midst of thee"], books: ["Exodus"], chapter: 23, verse: 25 },
    { phrases: ["not one of them shall be barren", "number of thy days i will fulfil"], books: ["Exodus"], chapter: 23, verse: 26 },
    { phrases: ["the lord bless thee and keep thee", "the lord make his face shine upon thee"], books: ["Numbers"], chapter: 6, verse: 24 },
    { phrases: ["god is not a man that he should lie", "neither the son of man that he should repent"], books: ["Numbers"], chapter: 23, verse: 19 },
    { phrases: ["remember the lord thy god for it is he that giveth thee power to get wealth", "power to get wealth"], books: ["Deuteronomy"], chapter: 8, verse: 18 },
    { phrases: ["diligently unto the voice of the lord thy god", "all these blessings shall come on thee and overtake thee"], books: ["Deuteronomy"], chapter: 28, verse: 1 },
    { phrases: ["the lord shall make thee the head and not the tail", "above only and thou shalt not be beneath"], books: ["Deuteronomy"], chapter: 28, verse: 13 },
    { phrases: ["be strong and of a good courage", "for the lord thy god is with thee whithersoever thou goest"], books: ["Joshua"], chapter: 1, verse: 9 },
    { phrases: ["choose you this day whom ye will serve", "as for me and my house we will serve the lord"], books: ["Joshua"], chapter: 24, verse: 15 },
    { phrases: ["enlarge my coast", "oh that thou wouldest bless me indeed", "keep me from evil that it may not grieve me"], books: ["1 Chronicles", "I Chronicles"], chapter: 4, verse: 10 },
    { phrases: ["they that sow in tears shall reap in joy"], books: ["Psalms", "Psalm"], chapter: 126, verse: 5 },
    { phrases: ["when the lord turned again the captivity of zion", "we were like them that dream"], books: ["Psalms", "Psalm"], chapter: 126, verse: 1 },
    { phrases: ["blessed is the man that walketh not in the counsel of the ungodly"], books: ["Psalms", "Psalm"], chapter: 1, verse: 1 },
    { phrases: ["whatsoever he doeth shall prosper"], books: ["Psalms", "Psalm"], chapter: 1, verse: 3 },
    { phrases: ["the heavens declare the glory of god"], books: ["Psalms", "Psalm"], chapter: 19, verse: 1 },
    { phrases: ["the lord is my light and my salvation whom shall i fear"], books: ["Psalms", "Psalm"], chapter: 27, verse: 1 },
    { phrases: ["wait on the lord be of good courage and he shall strengthen thine heart"], books: ["Psalms", "Psalm"], chapter: 27, verse: 14 },
    { phrases: ["weeping may endure for a night but joy cometh in the morning"], books: ["Psalms", "Psalm"], chapter: 30, verse: 5 },
    { phrases: ["taste and see that the lord is good"], books: ["Psalms", "Psalm"], chapter: 34, verse: 8 },
    { phrases: ["delight thyself also in the lord and he shall give thee the desires of thine heart"], books: ["Psalms", "Psalm"], chapter: 37, verse: 4 },
    { phrases: ["commit thy way unto the lord trust also in him"], books: ["Psalms", "Psalm"], chapter: 37, verse: 5 },
    { phrases: ["god is our refuge and strength a very present help in trouble"], books: ["Psalms", "Psalm"], chapter: 46, verse: 1 },
    { phrases: ["who forgiveth all thine iniquities who healeth all thy diseases"], books: ["Psalms", "Psalm"], chapter: 103, verse: 3 },
    { phrases: ["this is the day which the lord hath made we will rejoice and be glad in it"], books: ["Psalms", "Psalm"], chapter: 118, verse: 24 },
    { phrases: ["i shall not die but live and declare the works of the lord"], books: ["Psalms", "Psalm"], chapter: 118, verse: 17 },
    { phrases: ["send now prosperity", "o lord i beseech thee send now prosperity"], books: ["Psalms", "Psalm"], chapter: 118, verse: 25 },
    { phrases: ["let every thing that hath breath praise the lord"], books: ["Psalms", "Psalm"], chapter: 150, verse: 6 },
    { phrases: ["honour the lord with thy substance and with the firstfruits of all thine increase"], books: ["Proverbs"], chapter: 3, verse: 9 },
    { phrases: ["so shall thy barns be filled with plenty"], books: ["Proverbs"], chapter: 3, verse: 10 },
    { phrases: ["path of the just is as the shining light", "shineth more and more unto the perfect day"], books: ["Proverbs"], chapter: 4, verse: 18 },
    { phrases: ["keep thy heart with all diligence for out of it are the issues of life"], books: ["Proverbs"], chapter: 4, verse: 23 },
    { phrases: ["the blessing of the lord it maketh rich and he addeth no sorrow with it"], books: ["Proverbs"], chapter: 10, verse: 22 },
    { phrases: ["the name of the lord is a strong tower the righteous runneth into it"], books: ["Proverbs"], chapter: 18, verse: 10 },
    { phrases: ["for as he thinketh in his heart so is he"], books: ["Proverbs"], chapter: 23, verse: 7 },
    { phrases: ["where there is no vision the people perish"], books: ["Proverbs"], chapter: 29, verse: 18 },
    { phrases: ["to every thing there is a season and a time to every purpose under the heaven"], books: ["Ecclesiastes"], chapter: 3, verse: 1 },
    { phrases: ["two are better than one because they have a good reward for their labour"], books: ["Ecclesiastes"], chapter: 4, verse: 9 },
    { phrases: ["thou wilt keep him in perfect peace whose mind is stayed on thee"], books: ["Isaiah"], chapter: 26, verse: 3 },
    { phrases: ["when thou passest through the waters i will be with thee"], books: ["Isaiah"], chapter: 43, verse: 2 },
    { phrases: ["remember ye not the former things", "behold i will do a new thing now it shall spring forth"], books: ["Isaiah"], chapter: 43, verse: 18 },
    { phrases: ["behold i will do a new thing now it shall spring forth"], books: ["Isaiah"], chapter: 43, verse: 19 },
    { phrases: ["for my thoughts are not your thoughts neither are your ways my ways"], books: ["Isaiah"], chapter: 55, verse: 8 },
    { phrases: ["so shall my word be that goeth forth out of my mouth it shall not return unto me void"], books: ["Isaiah"], chapter: 55, verse: 11 },
    { phrases: ["the spirit of the lord god is upon me because the lord hath anointed me"], books: ["Isaiah"], chapter: 61, verse: 1 },
    { phrases: ["to give unto them beauty for ashes the oil of joy for mourning"], books: ["Isaiah"], chapter: 61, verse: 3 },
    { phrases: ["is there any thing too hard for me"], books: ["Jeremiah"], chapter: 32, verse: 27 },
    { phrases: ["prophesy upon these bones and say unto them o ye dry bones hear the word of the lord"], books: ["Ezekiel"], chapter: 37, verse: 4 },
    { phrases: ["the people that do know their god shall be strong and do exploits"], books: ["Daniel"], chapter: 11, verse: 32 },
    { phrases: ["my people are destroyed for lack of knowledge"], books: ["Hosea"], chapter: 4, verse: 6 },
    { phrases: ["i will pour out my spirit upon all flesh", "your sons and your daughters shall prophesy"], books: ["Joel"], chapter: 2, verse: 28 },
    { phrases: ["the years that the locust hath eaten", "restore to you the years"], books: ["Joel"], chapter: 2, verse: 25 },
    { phrases: ["write the vision and make it plain upon tables"], books: ["Habakkuk"], chapter: 2, verse: 2 },
    { phrases: ["though it tarry wait for it because it will surely come"], books: ["Habakkuk"], chapter: 2, verse: 3 },
    { phrases: ["the just shall live by his faith"], books: ["Habakkuk"], chapter: 2, verse: 4 },
    { phrases: ["the glory of this latter house shall be greater than of the former"], books: ["Haggai"], chapter: 2, verse: 9 },
    { phrases: ["bring ye all the tithes into the storehouse", "pour you out a blessing that there shall not be room enough to receive it"], books: ["Malachi"], chapter: 3, verse: 10 },
    { phrases: ["the sun of righteousness arise with healing in his wings"], books: ["Malachi"], chapter: 4, verse: 2 },
    { phrases: ["man shall not live by bread alone but by every word"], books: ["Matthew"], chapter: 4, verse: 4 },
    { phrases: ["ye are the light of the world a city that is set on an hill"], books: ["Matthew"], chapter: 5, verse: 14 },
    { phrases: ["upon this rock i will build my church and the gates of hell shall not prevail"], books: ["Matthew"], chapter: 16, verse: 18 },
    { phrases: ["whatsoever ye shall bind on earth shall be bound in heaven"], books: ["Matthew"], chapter: 18, verse: 18 },
    { phrases: ["if ye have faith as a grain of mustard seed"], books: ["Matthew"], chapter: 17, verse: 20 },
    { phrases: ["if thou canst believe all things are possible to him that believeth"], books: ["Mark"], chapter: 9, verse: 23 },
    { phrases: ["whosoever shall say unto this mountain be thou removed", "have faith in god"], books: ["Mark"], chapter: 11, verse: 23 },
    { phrases: ["what things soever ye desire when ye pray believe that ye receive them"], books: ["Mark"], chapter: 11, verse: 24 },
    { phrases: ["with god nothing shall be impossible"], books: ["Luke"], chapter: 1, verse: 37 },
    { phrases: ["give and it shall be given unto you good measure pressed down and shaken together"], books: ["Luke"], chapter: 6, verse: 38 },
    { phrases: ["men ought always to pray and not to faint"], books: ["Luke"], chapter: 18, verse: 1 },
    { phrases: ["behold i give unto you power to tread on serpents and scorpions"], books: ["Luke"], chapter: 10, verse: 19 },
    { phrases: ["god is a spirit and they that worship him must worship him in spirit and in truth"], books: ["John"], chapter: 4, verse: 24 },
    { phrases: ["the words that i speak unto you they are spirit and they are life"], books: ["John"], chapter: 6, verse: 63 },
    { phrases: ["ye shall know the truth and the truth shall make you free"], books: ["John"], chapter: 8, verse: 32 },
    { phrases: ["out of his belly shall flow rivers of living water"], books: ["John"], chapter: 7, verse: 38 },
    { phrases: ["without me ye can do nothing"], books: ["John"], chapter: 15, verse: 5 },
    { phrases: ["if ye abide in me and my words abide in you"], books: ["John"], chapter: 15, verse: 7 },
    { phrases: ["when he the spirit of truth is come he will guide you into all truth"], books: ["John"], chapter: 16, verse: 13 },
    { phrases: ["how god anointed jesus of nazareth with the holy ghost and with power"], books: ["Acts"], chapter: 10, verse: 38 },
    { phrases: ["so mightily grew the word of god and prevailed"], books: ["Acts"], chapter: 19, verse: 20 },
    { phrases: ["i am not ashamed of the gospel of christ for it is the power of god"], books: ["Romans"], chapter: 1, verse: 16 },
    { phrases: ["being justified by faith we have peace with god"], books: ["Romans"], chapter: 5, verse: 1 },
    { phrases: ["eye hath not seen nor ear heard neither have entered into the heart of man"], books: ["1 Corinthians", "I Corinthians"], chapter: 2, verse: 9 },
    { phrases: ["where the spirit of the lord is there is liberty"], books: ["2 Corinthians", "II Corinthians"], chapter: 3, verse: 17 },
    { phrases: ["the weapons of our warfare are not carnal but mighty through god"], books: ["2 Corinthians", "II Corinthians"], chapter: 10, verse: 4 },
    { phrases: ["christ hath redeemed us from the curse of the law"], books: ["Galatians"], chapter: 3, verse: 13 },
    { phrases: ["be not weary in well doing for in due season we shall reap"], books: ["Galatians"], chapter: 6, verse: 9 },
    { phrases: ["blessed us with all spiritual blessings in heavenly places in christ"], books: ["Ephesians"], chapter: 1, verse: 3 },
    { phrases: ["seated us together with him in heavenly places", "far above all principality and power"], books: ["Ephesians"], chapter: 2, verse: 6 },
    { phrases: ["being confident of this very thing that he which hath begun a good work in you"], books: ["Philippians"], chapter: 1, verse: 6 },
    { phrases: ["god shall supply all your need according to his riches in glory"], books: ["Philippians"], chapter: 4, verse: 19 },
    { phrases: ["study to shew thyself approved unto god a workman that needeth not to be ashamed"], books: ["2 Timothy", "II Timothy"], chapter: 2, verse: 15 },
    { phrases: ["wherefore seeing we also are compassed about with so great a cloud of witnesses"], books: ["Hebrews"], chapter: 12, verse: 1 },
    { phrases: ["follow peace with all men and holiness without which no man shall see the lord"], books: ["Hebrews"], chapter: 12, verse: 14 },
    { phrases: ["every good gift and every perfect gift is from above"], books: ["James"], chapter: 1, verse: 17 },
    { phrases: ["confess your faults one to another", "effectual fervent prayer of a righteous man availeth much"], books: ["James"], chapter: 5, verse: 16 },
    { phrases: ["beloved i wish above all things that thou mayest prosper and be in health"], books: ["3 John", "III John"], chapter: 1, verse: 2 },
    { phrases: ["now unto him that is able to keep you from falling and to present you faultless"], books: ["Jude"], chapter: 1, verse: 24 },
    { phrases: ["behold i stand at the door and knock"], books: ["Revelation"], chapter: 3, verse: 20 }
]

export function normalizePhraseWindow(text: string): string {
    return (text || "")
        .toLowerCase()
        .replace(/['’`]/g, "")
        .replace(/\bleopards?\b/g, "leper")
        .replace(/\bcle(?:o|a)s+ed\b/g, "cleansed")
        .replace(/\bwere\s+they\s+not\s+ten\s+that\s+were\s+cleansed\b/g, "were there not ten cleansed")
        .replace(/\b(?:we|were)\s+are\s+(?:denying|denied)\b/g, "where are the nine")
        .replace(/\bstanger\b/g, "stranger")
        .replace(/\bjesus\s+jes\b/g, "jesus")
        .replace(/\b(?:it\s+tone\s+that|ret\s+tone|reton|retoned)\b/g, "returned")
        .replace(/\b(?:now\s+)?(?:go\s+)?your\s+(?:feet|faith)\s+as\s+made\s+you\s+whole\b/g, "thy faith hath made thee whole")
        .replace(/\bgive\s+the\s+gled\s+to\s+go\b/g, "give glory to god")
        .replace(/\b(?:lo|love) and kindness\b/g, "lovingkindness")
        .replace(/\bth\s+faitfulness\b/g, "thy faithfulness")
        .replace(/\bfaitfulness\b/g, "faithfulness")
        .replace(/\bname of mosai\b/g, "name o most high")
        .replace(/\benlarge my course\b/g, "enlarge my coast")
        .replace(/\bhappen it\b/g, "happeneth")
        .replace(/\bright justness\b/g, "righteousness")
        .replace(/\bspirit of adaption\b/g, "spirit of adoption")
        .replace(/\b(?:my\s+)?eye\s+will\s+see\s+my\s+dis\s*\.?\s*ire\s+upon\s+my\s+enemies\b/g, "my eye shall see my desire on mine enemies")
        .replace(/\bdesound\s+the\s+weak\s+get\b/g, "desire of the wicked")
        .replace(/\bweak\s+get\s+that\s+rise\b/g, "wicked that rise")
        .replace(/\b(?:principath|principal)\b(?:\s+is\s+it\s+their\s+fault)?/g, "principal thing")
        .replace(/\byou'?re\s+getting\s+get\s+understanding\b/g, "all thy getting get understanding")
        .replace(/\bthankksgiving\b/g, "thanksgiving")
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
}

/**
 * Matches pre-warmed common biblical quotes & paraphrases in the trailing 240 chars
 * and verifies that the target reference exists in the loaded Bible translation.
 */
export function matchCommonBiblicalPhrase(rawText: string, cacheData: BibleCacheData): MatchResult | null {
    const normalized = normalizePhraseWindow(rawText)
    if (normalized.length < 14) return null
    const tail = normalized.length > 240 ? normalized.slice(-240) : normalized

    let best: { ref: string; score: number } | null = null
    for (const entry of COMMON_BIBLICAL_PHRASES) {
        for (const phrase of entry.phrases) {
            const idx = tail.lastIndexOf(phrase)
            if (idx < 0) continue

            let canonicalBook: string | null = null
            for (const candidateBook of entry.books) {
                const chapterData = cacheData.referenceIndex.get(`${candidateBook.toLowerCase()} ${entry.chapter}`)
                if (chapterData && entry.verse >= 1) {
                    const exactKey = `${chapterData.bookName.toLowerCase()} ${entry.chapter}:${entry.verse}`
                    if (cacheData.verseToIdMap.has(exactKey)) {
                        canonicalBook = chapterData.bookName
                        break
                    }
                }
            }
            if (!canonicalBook) continue

            const ref = `${canonicalBook} ${entry.chapter}:${entry.verse}`
            const score = idx + phrase.length * 2
            if (!best || score > best.score) {
                best = { ref, score }
            }
        }
    }

    if (!best) return null
    return {
        type: "scripture",
        content: best.ref,
        confidence: 90,
        scriptureMatchType: "content"
    }
}

