package app.tastytunes.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class RadioArtworkMatcherTest {
    @Test
    public void removesRecognizedTrailingVersionLabels() {
        assertEquals("Thriller", RadioArtworkMatcher.baseTitle("Thriller (New Remixed)"));
        assertEquals("Thriller", RadioArtworkMatcher.baseTitle("Thriller - Radio Edit - 2011 Remaster"));
        assertEquals("Don't You (Forget About Me)",
            RadioArtworkMatcher.baseTitle("Don't You (Forget About Me) [Radio Edit]"));
    }

    @Test
    public void preservesTitleTextAndDoesNotMatchAnotherVersion() {
        assertEquals("Don't You (Forget About Me)", RadioArtworkMatcher.baseTitle("Don't You (Forget About Me)"));
        assertEquals("Love - The Other Side", RadioArtworkMatcher.baseTitle("Love - The Other Side"));
        assertEquals("(Radio Edit)", RadioArtworkMatcher.baseTitle("(Radio Edit)"));
        assertFalse(RadioArtworkMatcher.titleMatches("Thriller (New Remixed)", "Thriller"));
        assertFalse(RadioArtworkMatcher.titleMatches("Thriller", "Thriller (Club Mix)"));
    }

    @Test
    public void verifiesFeaturedCreditsAndArtistPunctuation() {
        assertEquals(2, RadioArtworkMatcher.artistScore("Sinéad O’Connor", "Sinead O'Connor"));
        assertEquals(2, RadioArtworkMatcher.artistScore("Simon & Garfunkel", "Simon and Garfunkel"));
        assertEquals(2, RadioArtworkMatcher.artistScore("Artist (feat. Guest)", "Artist featuring Guest"));
        assertEquals(1, RadioArtworkMatcher.artistScore("Artist ft. Guest", "Artist"));
        assertEquals(0, RadioArtworkMatcher.artistScore("Artist ft. Guest", "Another Artist"));
        assertEquals(0, RadioArtworkMatcher.artistScore("Artist ft. Guest", "Guest"));
        assertEquals(0, RadioArtworkMatcher.artistScore("Artist ft. Guest", "Artist ft. Different Guest"));
    }

    @Test
    public void keepsNonLatinLettersAndMeaningfulMarks() {
        assertEquals(2, RadioArtworkMatcher.artistScore("坂本龍一", "坂本龍一"));
        assertEquals(0, RadioArtworkMatcher.artistScore("坂本龍一", "山下達郎"));
        assertTrue(RadioArtworkMatcher.titleMatches("こんにちは！", "こんにちは"));
        assertFalse(RadioArtworkMatcher.titleMatches("गीत", "गत"));
    }
}
