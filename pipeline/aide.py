"""Page « Aide » : foire aux questions rangée par thème, avec recherche (web/aide.js). Les réponses sont en HTML."""
import html
import re
import unicodedata

S = "Sorcier"
H = "Héros"


def fig(src, alt, legende, etroite=False):
    return (f'<figure class="faq-fig{" faq-fig-etroite" if etroite else ""}"><img src="images/{src}" alt="{alt}" loading="lazy" decoding="async">'
            f'<figcaption>{legende}</figcaption></figure>')


# (identifiant, titre du thème, tracé de l'icône, [(identifiant, question, profil minimum ou "", réponse)])
THEMES = [
    ("debuter", "Premiers pas", '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>', [
        ("cest-quoi", "C'est quoi, La Cote du Héros ?", "",
         "<p>Un guide gratuit, sans publicité, pour les amateurs de livres dont vous êtes le héros. Il vous aide à <strong>reconnaître</strong> chaque édition, à <strong>tenir votre collection</strong>, à savoir <strong>ce que vaut</strong> un livre d'occasion et à <strong>trouver</strong> ceux qui vous manquent.</p>"),
        ("gratuit", "Le site est-il gratuit ?", "",
         "<p>Oui, entièrement : pas d'abonnement, pas de publicité. Si vous souhaitez le soutenir, le bouton <strong>Offrir un café</strong>, en haut de la page, est là pour ça.</p>"),
        ("profils", "Visiteur, Héros, Sorcier : quelle différence ?", "",
         "<p>Trois profils, selon que vous êtes connecté ou non :</p>"
         '<div class="faq-tableau"><table><thead><tr><th scope="col"></th><th scope="col">Visiteur</th><th scope="col">Héros</th><th scope="col">Sorcier</th></tr></thead><tbody>'
         "<tr><th scope=\"row\">Chercher un livre, ouvrir sa fiche</th><td>✓</td><td>✓</td><td>✓</td></tr>"
         "<tr><th scope=\"row\">Niveau de prix (€ à €€€€€)</th><td>✓</td><td>✓</td><td>✓</td></tr>"
         "<tr><th scope=\"row\">Prix selon l'état</th><td></td><td>✓</td><td>✓</td></tr>"
         "<tr><th scope=\"row\">Ma collection et sa valeur</th><td></td><td>✓</td><td>✓</td></tr>"
         "<tr><th scope=\"row\">Une bonne affaire par jour</th><td></td><td>✓</td><td>✓</td></tr>"
         "<tr><th scope=\"row\">Toutes les bonnes affaires et annonces</th><td></td><td></td><td>✓</td></tr>"
         "<tr><th scope=\"row\">Évolution des prix, lot, guide PDF</th><td></td><td></td><td>✓</td></tr>"
         "</tbody></table></div>"
         "<p><strong>Visiteur</strong> : pas de compte. <strong>Héros</strong> : connecté avec Google, gratuit. <strong>Sorcier</strong> : un Héros avec des outils en plus, <strong>offert 3 mois</strong> à chaque nouveau compte.</p>"),
        ("installer", "Puis-je installer le site comme une application ?", "",
         "<p>Oui. Sur Android, touchez <strong>Installer La Cote du Héros</strong> quand le site vous le propose. Sur iPhone, touchez l'icône <strong>Partager</strong> de Safari, puis <strong>Sur l'écran d'accueil</strong>. Sur ordinateur, passez par le menu du navigateur. Le site s'ouvre ensuite d'un geste, comme une application, et marche sans réseau.</p>"),
        ("se-reperer", "Comment me repérer dans le site ?", "",
         "<p>Sur téléphone, la barre du bas vous mène partout : <strong>Accueil</strong>, <strong>L'étagère</strong>, <strong>Ma collection</strong>, <strong>Annonces</strong> et <strong>Compte</strong>. Sur ordinateur, le même menu est en haut de la page.</p>"),
    ]),
    ("compte", "Mon compte", '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20c.8-3.6 3.7-5.5 7-5.5s6.2 1.9 7 5.5"/>', [
        ("creer-compte", "Comment créer mon compte ?", "",
         "<ol><li>Touchez <strong>Compte</strong> (en bas sur téléphone, en haut sur ordinateur).</li><li>Choisissez <strong>Se connecter avec Google</strong>.</li><li>Une fenêtre vous souhaite la bienvenue et vous indique jusqu'à quand le profil Sorcier vous est offert.</li></ol><p>C'est tout : aucun mot de passe à retenir.</p>"),
        ("pourquoi-google", "Pourquoi faut-il un compte Google ?", "",
         "<p>Parce que votre collection est enregistrée <strong>dans votre propre Google Drive</strong>, et non chez nous. Vous la retrouvez ainsi sur tous vos appareils, et elle reste à vous.</p>"),
        ("sorcier-offert", "Comment profiter des 3 mois de Sorcier ?", "",
         "<p>Il n'y a rien à faire : ils commencent à votre première connexion. Les nouveaux outils apparaissent dans le menu <strong>Compte</strong>, à commencer par <strong>Butins et Annonces</strong> et le <strong>Guide de référence</strong>.</p>"),
        ("fin-sorcier", "Que se passe-t-il à la fin de mes 3 mois ?", "",
         "<p>Vous redevenez Héros. Votre compte et votre collection ne changent pas : seuls les outils du Sorcier disparaissent du menu.</p>"),
        ("mon-profil", "Comment savoir quel est mon profil ?", "",
         "<p>Ouvrez <strong>Compte</strong> : votre nom s'affiche avec un badge qui indique votre profil.</p>"),
        ("deconnexion", "Comment me déconnecter ?", H,
         "<p>Ouvrez <strong>Compte</strong>, puis <strong>Se déconnecter</strong>.</p>"),
        ("appareils", "Puis-je utiliser le site sur plusieurs appareils ?", H,
         "<p>Oui. Connectez-vous avec le même compte Google sur votre téléphone et votre ordinateur : votre collection vous suit partout, sans rien recopier.</p>"),
        ("synchroniser", "Ma collection n'est pas à jour sur mon autre appareil", H,
         "<p>Ouvrez <strong>Compte</strong>, puis <strong>Synchroniser maintenant</strong>. Vérifiez aussi que vous êtes connecté avec le même compte Google sur les deux appareils.</p>"),
    ]),
    ("livres", "Trouver un livre", '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>', [
        ("chercher", "Comment chercher un livre ?", "",
         "<p>Sur l'accueil, tapez un <strong>titre</strong>, un <strong>auteur</strong> ou le <strong>numéro ISBN</strong> (sous le code-barres), puis touchez <strong>Chercher</strong>. Connecté, vous pouvez aussi <strong>scanner</strong> le code-barres du livre.</p>"
         + fig("aide/recherche.webp", "L'accueil avec le champ de recherche et le bouton Scanner", "La recherche, sur l'accueil.")),
        ("etagere", "Comment parcourir l'étagère ?", "",
         "<p>Ouvrez <strong>L'étagère</strong>. Choisissez l'affichage : <strong>Étagère</strong> (les jaquettes), <strong>Liste</strong>, ou <strong>Par groupe</strong> (par série, édition, année ou éditeur). Le menu <strong>Trier</strong> change l'ordre.</p>"
         + fig("aide/etagere.webp", "L'étagère : choix de l'affichage, tri et jaquettes", "L'étagère et ses trois affichages.")),
        ("filtrer", "Comment ne voir que certains livres ?", "",
         "<p>Touchez <strong>Filtrer l'étagère</strong> : choisissez une série, un éditeur, des années, une ou plusieurs éditions (V1 à V5), ou seulement les livres encore en vente.</p>"),
        ("partager", "Comment partager une sélection ?", "",
         "<p>L'adresse de la page garde vos filtres : copiez-la et envoyez-la. La personne verra la même sélection.</p>"),
        ("fiche", "Que trouve-t-on dans la fiche d'un livre ?", "",
         "<p>Touchez une jaquette pour ouvrir sa fiche : l'éditeur, l'année, les auteurs, les <strong>autres éditions</strong> du livre, sa <strong>rareté</strong>, sa note, son <strong>prix selon l'état</strong>, et des boutons pour le chercher sur Leboncoin, Vinted, eBay ou Facebook.</p>"
         + fig("aide/fiche.webp", "La fiche d'un livre : titre, édition, jaquette, bouton Ajouter à ma collection et prix par état", "La fiche d'un livre (ici, vue par un visiteur).")),
        ("quelle-edition", "Comment savoir quelle édition j'ai ?", "",
         "<p>Ouvrez la fiche du livre et comparez votre couverture à celles des autres éditions. Le <strong>numéro ISBN</strong>, imprimé sous le code-barres, permet de trancher : il est propre à chaque édition. Le plus simple : scannez le livre.</p>"),
        ("v1-v5", "Que veulent dire V1, V2… V5 ?", "",
         "<p>Un même livre a pu paraître plusieurs fois, avec des couvertures différentes. Chaque parution est une <strong>édition</strong>, numérotée de V1 (la première) à V5 (la plus récente).</p><p>La V1 regroupe les éditions d'origine, en poche, des années 80 et 90. Les suivantes sont des rééditions, et la V5 se trouve encore neuve. Une édition peut valoir très cher quand une autre ne vaut presque rien.</p><p>Cette numérotation vient de la communauté des collectionneurs.</p>"),
        ("rarete", "Comment savoir si un livre est rare ?", "",
         "<p>La fiche indique sa <strong>rareté</strong>, d'après le nombre d'exemplaires imprimés et la part des collectionneurs qui le possèdent. C'est une information : elle n'entre pas dans le prix.</p>"),
        ("nouveautes", "Où voir les nouveautés et les livres à paraître ?", "",
         "<p>Sur l'accueil : <strong>Derniers ajouts</strong> pour les éditions récemment ajoutées au guide, et <strong>À paraître</strong> pour les livres annoncés.</p>"),
        ("tous-les-livres", "Existe-t-il une liste de tous les livres ?", "",
         '<p>Oui : le lien <a href="livre/">Tous les livres</a>, en bas de chaque page, mène à une page par livre.</p>'),
    ]),
    ("prix", "Les prix", '<path d="M17.5 7.5A6.5 6.5 0 1 0 17.5 16.5"/><path d="M5 10.5h8M5 13.5h8"/>', [
        ("cote", "Qu'est-ce que la cote ?", "",
         "<p>C'est le <strong>prix estimé</strong> d'un livre d'occasion, selon son état. Elle donne un ordre de grandeur : ce n'est ni un prix d'achat ni un prix de vente imposé. La négociation reste entre vous et le vendeur.</p><p>Sur l'étagère, la moyenne et la médiane suivent vos filtres. Un livre sans prix pour un état n'entre pas dans la moyenne de cet état.</p>"),
        ("euros", "Pourquoi je vois des € au lieu d'un prix ?", "",
         "<p>Sans compte, le site affiche un <strong>niveau de prix</strong> :</p><p class=\"faq-niveaux\"><span><b>€</b> moins de 10 €</span><span><b>€€</b> 10 à 20 €</span><span><b>€€€</b> 20 à 40 €</span><span><b>€€€€</b> 40 à 70 €</span><span><b>€€€€€</b> plus de 70 €</span></p>"
         '<p>Connectez-vous (c\'est gratuit) pour voir le prix exact, état par état. <a href="#q-creer-compte">Comment créer mon compte ?</a></p>'),
        ("etats", "Que veulent dire TBE, BE et C ?", "",
         "<ul><li><strong>TBE</strong>, très bon état : presque comme à la parution, peu ou pas de traces de lecture.</li><li><strong>BE</strong>, bon état : complet, coins légèrement frottés, pages un peu jaunies.</li><li><strong>C</strong>, convenable : complet et lisible, mais marqué par l'usage (plis, coins usés, dos passé).</li></ul><p>Le prix change selon l'état : un livre en TBE vaut plus que le même en C.</p>"),
        ("difference", "Pourquoi la cote est-elle différente d'une annonce que j'ai vue ?", "",
         "<p>La cote résume de nombreux prix. Une annonce isolée peut être bien plus chère ou bien moins chère : c'est justement ce qui permet de repérer les bonnes affaires.</p>"),
        ("origine-prix", "D'où viennent les prix ?", "",
         "<p>Des annonces d'occasion en ligne, des prix des éditeurs pour les livres encore vendus neufs, et de vérifications faites à la main. Les prix récents comptent plus que les anciens. Le détail est dans <a href=\"le-projet.html\">Le projet</a>.</p>"),
        ("fiable", "Les prix sont-ils fiables ?", "",
         "<p>Ce sont des estimations : la fiche indique d'où vient le prix et son niveau de confiance. Le site est encore en construction et les prix sont vérifiés au fur et à mesure. Un prix vous semble faux ? <a href=\"#q-erreur\">Signalez-le</a>.</p>"),
        ("selection", "Comment connaître le prix d'un ensemble de livres ?", "",
         "<p>Filtrez l'étagère (une série, par exemple), puis ouvrez <strong>Cote de la sélection</strong> : vous voyez le prix moyen, le prix du milieu et l'écart entre le moins cher et le plus cher.</p>"),
        ("prix-bouge", "Comment savoir si un prix monte ou baisse ?", "",
         "<p>Chaque mois, l'article <strong>Le marché du mois</strong>, dans la <a href=\"communaute.html\">Communauté</a>, fait le point pour tout le monde. Les Sorciers ont en plus la page <strong>Évolutions des prix</strong>.</p>"),
    ]),
    ("collection", "Ma collection", '<path d="M5 4.5h10a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3zM8 4.5V17"/>', [
        ("ajouter-collection", "Comment ajouter un livre à ma collection ?", H,
         "<p>Ouvrez la fiche du livre et touchez <strong>Ajouter à ma collection</strong>. Sur ordinateur, vous pouvez aussi survoler une jaquette de l'étagère et choisir directement son état : <strong>C</strong>, <strong>BE</strong> ou <strong>TBE</strong>.</p>"),
        ("scanner", "Comment scanner mes livres ?", H,
         "<p>Touchez <strong>Scanner</strong>, puis cadrez le code-barres au dos du livre, bien éclairé : il se lit tout seul. Pour en ajouter plusieurs, choisissez <strong>Scanner plusieurs livres</strong> et passez-les l'un après l'autre. L'image reste dans votre téléphone : rien n'est envoyé.</p>"),
        ("scan-ne-marche-pas", "Le scan ne fonctionne pas", H,
         "<ul><li>Autorisez l'accès à l'appareil photo quand le navigateur le demande.</li><li>Éclairez bien le code-barres et tenez le téléphone à une dizaine de centimètres.</li><li>Sinon, tapez simplement le numéro ISBN à la main.</li></ul>"),
        ("inventaire", "J'ai beaucoup de livres : comment aller plus vite ?", H,
         "<p>Dans <strong>Ma collection</strong>, lancez l'<strong>Inventaire guidé</strong> : choisissez vos séries, puis vos éditions, puis cochez les couvertures. Vous pouvez tout cocher d'un coup, ou taper des numéros comme « 1, 5, 10-15 ».</p>"),
        ("importer", "Puis-je importer une liste de livres ?", H,
         "<p>Oui : <strong>Importer une liste</strong> accepte des numéros ISBN, un par ligne. <strong>Importer un fichier</strong> reprend une collection exportée auparavant.</p>"),
        ("etat-exemplaires", "Comment indiquer l'état et le nombre d'exemplaires ?", H,
         "<p>Pour chaque livre de votre collection, choisissez son état (C, BE ou TBE) et le nombre d'exemplaires que vous avez.</p>"),
        ("doubles", "Comment gérer mes doubles ?", H,
         "<p>Les exemplaires en trop sont rangés dans <strong>Doubles à vendre</strong>. Pratique pour savoir quoi proposer à la vente ou à l'échange.</p>"),
        ("a-trouver", "Comment tenir une liste des livres que je cherche ?", H,
         "<p>Ajoutez-les à votre liste <strong>À trouver</strong>. Si vous êtes Sorcier, une étoile ★ vous signale ceux qui ont une bonne affaire en ce moment.</p>"),
        ("valeur", "Combien vaut ma collection ?", H,
         "<p><strong>Ma collection</strong> estime sa valeur, série par série, et la suit dans le temps. C'est une estimation, calculée à partir des prix du guide.</p>"),
        ("damier", "Comment lire la carte de ma collection ?", S,
         "<p>Cette grille de quatre cases range vos livres selon deux questions : le livre est-il <strong>cher</strong>, et en trouve-t-on <strong>beaucoup d'annonces</strong> ? Le nombre dans chaque case est celui de vos exemplaires.</p>"
         '<div class="faq-tableau"><table><thead><tr><th scope="col"></th><th scope="col">Peu d\'annonces</th><th scope="col">Beaucoup d\'annonces</th></tr></thead><tbody>'
         "<tr><th scope=\"row\">Cher</th><td><strong>La rareté</strong></td><td><strong>Cher et liquide</strong></td></tr>"
         "<tr><th scope=\"row\">Bon marché</th><td><strong>Un marché calme</strong></td><td><strong>Le courant</strong></td></tr></tbody></table></div>"
         "<ul><li><strong>La rareté</strong> : peu de vendeurs et un prix élevé. Ce sont les livres les plus difficiles à retrouver.</li>"
         "<li><strong>Cher et liquide</strong> : un prix élevé, mais on en voit souvent passer.</li>"
         "<li><strong>Un marché calme</strong> : peu d'annonces, et un prix qui reste bas.</li>"
         "<li><strong>Le courant</strong> : facile à trouver, à petit prix.</li></ul>"
         "<p>« Cher » et « beaucoup » se jugent par rapport aux autres livres du guide : la limite est placée au milieu, avec autant de livres au-dessus qu'en dessous. Un livre peut donc changer de case quand sa cote ou le nombre d'annonces évolue.</p>"
         "<p>La petite grille est sur l'accueil, dans « Ma collection ». La grande, avec la valeur de chaque case, est dans <strong>Ma collection</strong>, onglet <strong>Analyse</strong>. Un livre sans ISBN ou sans cote n'est pas classé.</p>"),
        ("exporter", "Comment garder une copie de ma collection ?", H,
         "<p>Touchez <strong>Exporter ma collection</strong> : vous obtenez un fichier que vous pouvez garder ou ouvrir dans un tableur.</p>"),
        ("noter", "Comment noter un livre ?", H,
         "<p>Ouvrez sa fiche et donnez-lui une note de 1 à 5. Tout le monde voit la note moyenne de chaque livre.</p>"),
    ]),
    ("affaires", "Bonnes affaires", '<path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20"/>', [
        ("ou-affaires", "Où trouver les bonnes affaires ?", S,
         "<p>Ouvrez <strong>Annonces</strong> (en bas sur téléphone) ou <strong>Butins et Annonces</strong> (dans le menu). La page a trois onglets : <strong>Butin</strong>, <strong>Annonces</strong> et <strong>Analyse</strong>.</p>"
         + fig("aide/onglets.webp", "Les onglets Butin, Annonces et Analyse, avec la période, l'affichage, la recherche et les préréglages", "Le haut de l'onglet Annonces.")),
        ("butin", "Qu'est-ce que le Butin ?", S,
         "<p>La liste des annonces <strong>à moitié prix de la cote ou moins</strong>, sans compter le port, et toutes celles à 2 € ou moins, encore en ligne. C'est le plus rapide pour dénicher un livre pas cher. Rangez-les par plus grosse économie ou plus forte réduction, et cochez <strong>Mes « à trouver » seulement</strong> pour ne voir que vos livres recherchés.</p>"),
        ("annonces", "Que montre l'onglet Annonces ?", S,
         "<p>Toutes les annonces repérées par le site, d'où qu'elles viennent. Choisissez la période (<strong>Aujourd'hui</strong>, <strong>Cette semaine</strong>, <strong>Toutes</strong>), l'affichage (<strong>Jaquettes</strong> ou <strong>Liste</strong>), ou tapez un mot du titre dans <strong>Chercher un livre</strong>.</p>"),
        ("chasse-veille", "À quoi servent les boutons Chasse, Veille et À trouver ?", S,
         "<p>Ils font le tri pour vous, d'un seul geste :</p><ul><li><strong>Chasse</strong> : les meilleures affaires, les plus récentes d'abord. Le bouton à toucher pour trouver un livre pas cher.</li><li><strong>Veille</strong> : les annonces arrivées aujourd'hui, pour un coup d'œil quotidien.</li><li><strong>À trouver</strong> : les annonces des livres que vous avez marqués « À trouver » sur l'étagère.</li></ul>"),
        ("filtres", "Comment filtrer les annonces ?", S,
         "<p>Touchez <strong>Filtres et tri</strong> : vos livres à trouver, les pépites, les annonces moins chères que la cote, celles sans point à vérifier, puis le site de vente, la série, l'édition, l'état ou une fourchette de prix. <strong>Tout effacer</strong> remet tout à zéro.</p>"),
        ("lire-carte", "Comment lire une carte d'annonce ?", S,
         '<div class="faq-carte">' + fig("aide/carte.webp", "Une carte d'annonce avec six repères numérotés", "Une carte d'annonce.", etroite=True) +
         "<ol class=\"faq-reperes\"><li><strong>L'étiquette</strong> compare le prix sans le port à la cote. Touchez-la, ou touchez <strong>Les annonces</strong>, pour voir toutes les annonces du livre, de la moins chère à la plus chère.</li>"
         "<li><strong>Le prix</strong> sans le port, le prix livré entre parenthèses, et <strong>Voir l'annonce</strong> pour l'ouvrir sur son site.</li>"
         "<li><strong>La cote du site</strong> et l'écart : en rouge plus cher, en vert moins cher.</li>"
         "<li><strong>La barre</strong> : chaque trait est une annonce du même livre dans le même état. Le rond doré, c'est celle-ci ; le trait clair, la cote. À gauche les moins chères, à droite les plus chères.</li>"
         "<li><strong>L'état</strong> du livre et le site de vente.</li>"
         "<li><strong>Les dates</strong> : <a href=\"#q-dates\">voir plus bas</a>.</li></ol></div>"),
        ("etiquettes", "Que veulent dire Pépite, Pas cher, Trop cher… ?", S,
         '<ul class="faq-etiquettes">'
         '<li><span class="rc-pastille rc-v-super">🔥 Super pépite</span> un cinquième de la cote ou moins</li>'
         '<li><span class="rc-pastille rc-v-pepite">Pépite</span> à moitié prix ou moins, ou 2 € ou moins</li>'
         '<li><span class="rc-pastille rc-v-dessous">Pas cher</span> un peu moins cher que la cote</li>'
         '<li><span class="rc-pastille rc-v-dans">Dans les prix</span> à peu près la cote</li>'
         '<li><span class="rc-pastille rc-v-dessus">Trop cher</span> plus cher que la cote</li>'
         '<li><span class="rc-pastille rc-v-cher">Très cher</span> bien plus cher que la cote</li></ul>'),
        ("dates", "Que veulent dire « Publiée », « Trouvée » et « Vue par le site » ?", S,
         "<ul><li><strong>Publiée</strong> : le jour où le vendeur a mis l'annonce en ligne. En vert, elle est toute récente ; en rouge pâle, elle est en ligne depuis plus d'un mois, souvent parce que le prix est trop élevé.</li>"
         "<li><strong>Trouvée</strong> : le jour et l'heure où le site l'a repérée.</li>"
         "<li><strong>Vue par le site</strong> : affiché seul quand le site de vente ne donne pas la date de mise en ligne (souvent Vinted).</li></ul>"),
        ("nouveau", "Que signifie le badge « Nouveau » ?", S,
         "<p>L'annonce a été mise en ligne il y a deux jours ou moins.</p>"),
        ("prix-lot", "Pourquoi certaines annonces affichent-elles « Lot de 5 » ?", S,
         "<p>L'annonce vend plusieurs livres ensemble. Le prix affiché est la <strong>part de ce livre</strong> dans le lot, pour pouvoir le comparer à sa cote.</p>"),
        ("analyse", "Que montre l'onglet Analyse ?", S,
         "<p>Des chiffres sur le marché : par année, édition, série ou éditeur, le rythme des annonces, et le détail livre par livre.</p>"),
        ("pepite-du-jour", "Qu'est-ce que la pépite du jour ?", H,
         "<p>Chaque jour, le site offre à tous les comptes une bonne affaire : une annonce nettement moins chère que la cote. Les Sorciers, eux, voient toutes les pépites.</p>"),
        ("avant-achat", "Que vérifier avant d'acheter ?", "",
         "<p>Ouvrez toujours l'annonce : vérifiez que c'est bien le bon livre et la bonne édition, son état réel (photos) et les frais de port. Un prix très bas peut cacher une erreur.</p>"),
        ("commission", "Le site touche-t-il une commission sur les ventes ?", "",
         "<p>Non. Le site ne vend rien, n'est affilié à aucun site de vente et ne touche rien : il vous montre simplement les annonces.</p>"),
    ]),
    ("sorcier", "Outils du Sorcier", '<path d="M12 3l2.2 4.6 5 .7-3.6 3.5.9 5L12 14.5 7.5 16.8l.9-5L4.8 8.3l5-.7z"/><path d="M6 21h12"/>', [
        ("lot", "Comment estimer le prix d'un lot ?", S,
         "<p>Sur l'étagère, cochez la case de plusieurs jaquettes. Une barre apparaît en bas de l'écran : <strong>Offrez</strong> (combien proposer pour acheter le lot), <strong>Affichez</strong> (à quel prix le vendre), la facilité d'achat ou de vente, et le <strong>port</strong>. <strong>Vider</strong> retire tous les livres du lot.</p>"
         + fig("lot.webp", "La barre du lot en bas de l'étagère", "La barre du lot.")),
        ("guide", "Comment télécharger le guide de référence ?", S,
         "<p>Ouvrez <strong>Compte</strong>, puis <strong>Guide de référence (PDF)</strong>. Ce document réunit plus de 500 éditions, éditeur par éditeur, et il est mis à jour chaque jour.</p>"
         + fig("guide-reference.webp", "Le guide de référence en PDF", "Le guide de référence.")),
        ("guide-partage", "Puis-je partager le guide ?", S,
         "<p>Merci de le garder pour vous : il porte votre prénom en bas de chaque page et il est réservé aux Sorciers.</p>"),
        ("evolutions", "Où voir l'évolution des prix ?", S,
         "<p>Ouvrez <strong>Compte</strong>, puis <strong>Évolutions des prix</strong> : les livres dont le prix a le plus monté ou le plus baissé récemment.</p>"),
        ("livre-manquant", "Un livre manque au guide : comment l'ajouter ?", "",
         "<p><strong>Si vous êtes Sorcier</strong> : ouvrez <strong>Compte</strong>, puis <strong>Ajouter des livres</strong>, et scannez le code-barres ou tapez le numéro ISBN (20 livres par envoi, 3 envois par jour).</p><p><strong>Sinon</strong> : écrivez-nous depuis la page <a href=\"contact.html\">Contact</a>, avec le titre et, si possible, l'ISBN.</p>"),
    ]),
    ("communaute", "Communauté et contact", '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3 2.7-4.8 5.5-4.8s4.9 1.8 5.5 4.8"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.4c2.5-.3 4.4 1.3 5 4.1"/>', [
        ("communaute", "Que trouve-t-on dans la Communauté ?", "",
         '<p>Les nouvelles du site, <strong>La lettre du héros</strong> chaque mois, <strong>Le marché du mois</strong>, des articles pratiques, et une sélection de chaînes, blogs, collectionneurs et boutiques à suivre. <a href="communaute.html">Ouvrir la Communauté</a>.</p>'),
        ("y-figurer", "Je tiens une chaîne, un blog ou une boutique : puis-je y figurer ?", "",
         '<p>Avec plaisir : écrivez-nous depuis la page <a href="contact.html">Contact</a>, avec l\'adresse et deux lignes de présentation. La sélection se fait au cas par cas.</p>'),
        ("erreur", "J'ai trouvé une erreur : comment la signaler ?", "",
         '<p>Merci ! Écrivez-nous depuis la page <a href="contact.html">Contact</a> en précisant le livre (titre et, si possible, ISBN) et ce qui ne va pas : titre, édition, jaquette ou prix.</p>'),
        ("contact", "Comment vous contacter ?", "",
         '<p>Par le formulaire de la page <a href="contact.html">Contact</a> : une question, une idée, un prix constaté, une proposition.</p>'),
        ("soutenir", "Comment soutenir le site ?", "",
         "<p>En le faisant connaître, en signalant les erreurs, ou en touchant <strong>Offrir un café</strong>. Merci !</p>"),
    ]),
    ("donnees", "Vos données", '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', [
        ("ou-collection", "Où est enregistrée ma collection ?", H,
         "<p>Dans <strong>votre propre Google Drive</strong>, dans un espace réservé que seul ce site peut ouvrir. Elle n'est pas enregistrée chez nous.</p>"),
        ("email", "Voyez-vous mon adresse e-mail ou mes fichiers ?", "",
         "<p>Non. Le site ne conserve pas votre adresse e-mail et ne voit pas vos autres fichiers Google.</p>"),
        ("pub", "Y a-t-il de la publicité ou du pistage ?", "",
         "<p>Non : ni publicité, ni lien d'affiliation, et le site ne mesure pas vos visites.</p>"),
        ("supprimer", "Comment supprimer mes données ?", H,
         '<p>Vous pouvez tout supprimer à tout moment. La marche à suivre est sur la page <a href="confidentialite.html">Confidentialité</a>.</p>'),
    ]),
    ("souci", "Un souci ?", '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.3" r=".6"/>', [
        ("pas-a-jour", "La page n'affiche pas la dernière nouveauté", "",
         "<p>Rechargez la page. Sur téléphone, il faut parfois la recharger <strong>deux fois</strong>.</p>"),
        ("pas-acces", "Je ne vois pas le Butin ni les annonces", "",
         '<p>Ce sont des outils du Sorcier. Vérifiez que vous êtes connecté et ouvrez <strong>Compte</strong> : votre badge indique votre profil. <a href="#q-fin-sorcier">Que se passe-t-il à la fin des 3 mois ?</a></p>'),
        ("connexion", "La connexion avec Google ne fonctionne pas", "",
         "<ul><li>Autorisez les fenêtres qui s'ouvrent (fenêtres pop-up) pour ce site.</li><li>Réessayez depuis <strong>Compte</strong>, ou touchez <strong>Reconnecter</strong> s'il s'affiche.</li><li>Vérifiez que votre navigateur est à jour.</li></ul>"),
        ("collection-disparue", "Ma collection a disparu !", H,
         "<p>Pas de panique : elle est dans votre Google Drive. Vérifiez que vous êtes connecté avec le <strong>même compte Google</strong>, puis touchez <strong>Synchroniser maintenant</strong> dans le menu <strong>Compte</strong>. Si elle n'apparaît toujours pas, <a href=\"contact.html\">écrivez-nous</a>.</p>"),
        ("chargement", "Les annonces restent sur « Chargement… »", S,
         "<p>Patientez quelques secondes : le site réessaie de lui-même. Si un bouton <strong>Réessayer</strong> apparaît, touchez-le, et vérifiez votre connexion internet.</p>"),
    ]),
]


def _plat(t):
    """Texte sans balises ni accents, en minuscules : sert à la recherche."""
    t = re.sub(r"<[^>]+>", " ", html.unescape(t))
    t = unicodedata.normalize("NFD", t)
    return re.sub(r"\s+", " ", "".join(c for c in t if unicodedata.category(c) != "Mn")).lower().strip()


def _ico(d, taille=18):
    return (f'<svg viewBox="0 0 24 24" width="{taille}" height="{taille}" fill="none" stroke="currentColor" stroke-width="1.9" '
            f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{d}</svg>')


def corps():
    """Corps de la page Aide."""
    nb = sum(len(q) for *_, q in THEMES)
    puces = "".join(f'<a href="#theme-{tid}" data-theme="{tid}">{_ico(ico, 16)}<span>{titre}</span></a>' for tid, titre, ico, _ in THEMES)
    sections = []
    for tid, titre, ico, questions in THEMES:
        items = []
        for qid, question, profil, reponse in questions:
            badge = f'<span class="faq-profil faq-profil-{"sorcier" if profil == S else "heros"}">{profil}</span>' if profil else ""
            items.append(f'<details class="faq-q" id="q-{qid}" data-texte="{html.escape(_plat(question + " " + reponse + " " + titre))}">'
                         f'<summary><span class="faq-question">{question}</span>{badge}<span class="faq-chevron" aria-hidden="true"></span></summary>'
                         f'<div class="faq-r">{reponse}</div></details>')
        sections.append(f'<section class="faq-theme" id="theme-{tid}" aria-labelledby="titre-{tid}">'
                        f'<h2 id="titre-{tid}">{_ico(ico, 22)}{titre}</h2>{"".join(items)}</section>')
    return f'''<p class="surtitre">Aide</p>
<h1>Questions fréquentes</h1>
<p class="chapeau">Tout pour bien utiliser La Cote du Héros. Tapez un mot, ou choisissez un thème.</p>

<div class="faq-outils">
  <div class="faq-recherche" role="search">
    {_ico('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>')}
    <label class="sr-only" for="faq-q">Chercher dans l'aide</label>
    <input type="search" id="faq-q" placeholder="Scanner, prix, Butin, édition…" autocomplete="off" spellcheck="false">
  </div>
  <nav class="faq-themes" aria-label="Thèmes de l'aide">{puces}</nav>
  <p class="faq-bilan sous" id="faq-bilan" aria-live="polite">{nb} questions.</p>
</div>

<p class="faq-vide" id="faq-vide" hidden>Aucune question ne correspond. Essayez un autre mot, ou <a href="contact.html">posez-nous la question</a>.</p>

{chr(10).join(sections)}

<aside class="faq-fin">
  <h2>Vous n'avez pas trouvé ?</h2>
  <p>Posez-nous votre question : nous répondons à chaque message, et la réponse viendra peut-être enrichir cette page.</p>
  <p><a class="bouton" href="contact.html">Nous écrire</a></p>
</aside>'''
